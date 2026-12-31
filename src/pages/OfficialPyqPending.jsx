/**
 * Official previous-year papers — pending approval bank.
 * Import official PDFs/JSON → review → Reviewed — Approve (not shown to students)
 * → fill tags, answers, solutions → Publish (final ids, PYQ + Question Bank)
 * or Reject (stays out of student PYQ).
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { isAdminLoggedIn } from '../utils/auth.js'
import { LOCAL_QUALITY_REVISION } from '../utils/officialPyqLocalQuality.js'
import {
  OFFICIAL_PYQ_EXAMS,
  OFFICIAL_PYQ_PORTALS,
  listOfficialPyqSourceSlots,
  getOfficialPyqExamLabel,
} from '../data/officialPyqSources'
import {
  listOfficialPyqPendingSummaries,
  hydrateOfficialPyqPendingSummariesIfEmpty,
  pendingPaperFromSourceSlot,
  findOfficialPyqPendingBySourceSlot,
  getOfficialPyqPendingPaper,
  getOfficialPyqPendingPreviewPaper,
  getOfficialPyqPendingOcrText,
  updateOfficialPyqPendingPaper,
  countOfficialPyqPendingReview,
  officialPyqPaperToSummary,
  recoverOfficialPyqQuestionsFromStore,
  findOfficialPyqSiblingWithQuestions,
  countFilledOfficialPyqQuestions,
  isBookPaper,
  isOtherPaper,
  officialPyqPaperQuestionCount,
  restoreOfficialPyqPendingFromIdbIfNeeded,
} from '../utils/officialPyqPendingStore'
import ErrorBoundary from '../components/ErrorBoundary.jsx'
import OfficialPyqReplicaControls from '../components/OfficialPyqReplicaControls.jsx'
import OfficialPyqHybridFill from '../components/OfficialPyqHybridFill.jsx'
import OfficialPyqTabList, { paperListTitle } from './OfficialPyqTabList.jsx'
import OfficialPyqPreviewPager from './OfficialPyqPreviewPager.jsx'
import OfficialPyqKnownUploadErrors from '../components/OfficialPyqKnownUploadErrors.jsx'
import AppErrorLogPanel from '../components/AppErrorLogPanel.jsx'
import { countOpenAppErrors } from '../utils/appErrorLog.js'
import { resetOfficialPyqSplitWorker, peekOfficialPyqSplitKeep } from '../utils/officialPyqSplitWorker.js'
import {
  listOfficialPyqMissingSlots,
  officialPyqExpectedTotal,
  reserveOfficialPyqMissingSlots,
} from '../utils/officialPyqMissingSlots.js'
import { buildLiteExtractionSummary } from '../utils/pyqOcrCountLite.js'
import { applyOfficialPyqPublicSnapshotOnce } from '../utils/applyOfficialPyqPublicSnapshot.js'
import { officialPyqPublishGaps } from '../utils/officialPyqPublishFlow.js'
import {
  defaultUploadExpectedQuestionCount,
  uploadExpectedCountHint,
} from '../utils/pyqGeminiExtract.js'
import { parseOfficialPyqMainSittingFromFiles } from '../utils/officialPyqMainSitting.js'

const ExtractionSummaryTable = lazy(() => import('../components/ExtractionSummaryTable.jsx'))
const OfficialPyqOriginalComparePanel = lazy(() => import('../components/OfficialPyqOriginalComparePanel.jsx'))
const OfficialPyqPaperFactsForm = lazy(() => import('../components/OfficialPyqPaperFactsForm.jsx'))
const BookIngestPanel = lazy(() => import('../components/BookIngestPanel.jsx'))
const OFFICIAL_PYQ_CARD_CHANGED_EVENT = 'testvantage:official-pyq-card-changed'


const OFFICIAL_PYQ_UI_KEY = 'testvantage-official-pyq-ui'
const ANY_PAPER_UI_KEY = 'testvantage-any-paper-ui'
const BOOK_UI_KEY = 'testvantage-book-pdf-ui'
/** Open paper and tab are remembered apart for official papers and "Upload any paper". */
let uiKey = OFFICIAL_PYQ_UI_KEY

function readOfficialPyqUi() {
  try {
    const raw = sessionStorage.getItem(uiKey)
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

function writeOfficialPyqUi(patch) {
  try {
    sessionStorage.setItem(uiKey, JSON.stringify({ ...readOfficialPyqUi(), ...patch }))
  } catch {
    /* ignore quota */
  }
}

/** Run heavy sync work after paint so clicks stay responsive. */
async function runHeavyWork(fn) {
  await yieldToUi()
  if (typeof scheduler !== 'undefined' && typeof scheduler.yield === 'function') {
    await scheduler.yield()
  }
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(fn())
      } catch (err) {
        reject(err)
      }
    }, 0)
  })
}

const OcrOutputFormatPicker = lazy(() => import('../components/OcrOutputFormatPicker.jsx'))

const API_BASE = ''
const API_FETCH_MS = 8000
/** Red-banner lines that come from the per-card content check; replaced, never stacked, on each re-check. */
const CARD_REVIEW_LINE = /The marked part is the problem|missing a list|^Go to Q /
/** Local Mathpix re-parse only — no Gemini wait on this button. */
const RE_PARSE_LOCAL_MS = 45_000
/**
 * Upload past Mathpix with no new progress step for this long is stuck. The split, the
 * 12 s Gemini try, saving and storing the original together can take minutes.
 */
/** Mathpix / split phase — real hangs should stop quickly. */
const UPLOAD_STALL_MS = 120_000
/**
 * Gemini page rescue for Advanced (36–42 pages) can sit on one page for minutes
 * during gateway retries; a 2-minute stall abort left JA2023P1 at ~31 Q.
 */
const UPLOAD_STALL_GEMINI_MS = 720_000
const UPLOAD_STALLED_MESSAGE =
  'The upload made no progress for 2 minutes and was stopped. Nothing new was saved. Upload the same PDF again: the earlier Mathpix reading is reused, so there is no second OCR bill. Do not Approve.'
const UPLOAD_STALLED_GEMINI_MESSAGE =
  'Gemini page reading made no progress for 12 minutes and was stopped. Upload the same PDF again (Mathpix is reused — no second OCR bill). Keep the bottom panel open and leave this tab in the foreground so the browser does not freeze timers.'
/**
 * After Mathpix: splitting, the booklet merge, the quality check and storing the PDF run in the browser.
 * They can take a few minutes on a 50+ question paper, so they get their own, longer window.
 */
const UPLOAD_STALL_AFTER_OCR_MS = 600_000
const UPLOAD_STALLED_AFTER_OCR_MESSAGE =
  'Splitting or saving the paper took more than 10 minutes and was stopped. The paper may already be in Pending approval: check the Pending list before you upload the same PDF again. Do not Approve until the question count is right.'

/** @param {string} label */
function isAfterOcrUploadLabel(label) {
  return /split|booklet|merging|quality|storing|saving/i.test(String(label || ''))
}

/** @param {string} label */
function isReParseProgressLabel(label) {
  return /re-pars|gemini split|stored ocr|healing question|keeping stored|copying answers|saving cards|splitting stored|saved pdf|mathpix re-read|filled gaps|checking saved|loading saved/i.test(
    String(label ?? ''),
  )
}

/** Let React paint busy/spinner before heavy dynamic imports. */
function yieldToUi() {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve()
    }
    // rAF can stall in a background / throttled tab — always fall back to a short timer.
    try {
      requestAnimationFrame(() => {
        requestAnimationFrame(finish)
      })
    } catch {
      /* ignore */
    }
    setTimeout(finish, 48)
  })
}

/**
 * @param {'jee-main' | 'jee-advanced' | 'neet'} exam
 * @param {boolean} [other] an uploaded other paper (a class test can be short)
 */
function expectedMinOfficialPyqCount(exam, other = false) {
  if (other) return 1
  if (exam === 'jee-advanced') return 40
  if (exam === 'jee-main') return 20
  if (exam === 'neet') return 30
  return 8
}

/** @param {string} iso YYYY-MM-DD */
function jeeMainSessionFromDate(iso) {
  const m = Number(String(iso || '').slice(5, 7))
  if (m >= 1 && m <= 2) return 'January Session'
  if (m >= 3 && m <= 4) return 'April Session'
  return ''
}

/**
 * @param {number} year
 * @param {string} iso
 * @param {number} shift
 * @param {(d: string) => string} [pretty]
 */
function jeeMainPaperLabel(year, iso, shift, pretty) {
  const dateBit = pretty && iso ? pretty(iso) : iso || ''
  const shiftBit = shift === 1 || shift === 2 ? `Shift ${shift}` : ''
  return [`JEE Main ${year}`, dateBit, shiftBit].filter(Boolean).join(' · ')
}

function paperIsApprovedOrPublished(paper) {
  return paper?.status === 'approved' || paper?.status === 'published'
}

function paperHasStoredOcr(paper) {
  if (String(paper?.preparedText ?? '').trim().length >= 80) return true
  return /prepared OCR|PDF text|vision text|Mathpix/i.test(String(paper?.notes ?? ''))
}

function extractSummaryFromNotes(notes) {
  const m = String(notes ?? '').match(/^Extract summary:[^\n]+/im)
  return m ? m[0].replace(/^Extract summary:\s*/i, '').trim() : ''
}

function loadOfficialPyqApproval() {
  return import('../utils/officialPyqApproval.js')
}

function loadOfficialPyqExtractHelpers() {
  return import('../utils/pyqGeminiExtract.js')
}

function loadOfficialPyqHeal() {
  return import('../utils/extendTruncatedStem.js')
}

/** Mathpix picture links expire; local copies are cut once per app session. */
let picturesKeptThisSession = false

/** Run work after paint; prefer idle time so row clicks stay responsive. */
function scheduleIdleWork(fn, { timeoutMs = 1500, fallbackMs = 48 } = {}) {
  let cancelled = false
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(() => {
      if (!cancelled) fn()
    }, { timeout: timeoutMs })
    return () => {
      cancelled = true
      cancelIdleCallback(id)
    }
  }
  const id = setTimeout(() => {
    if (!cancelled) fn()
  }, fallbackMs)
  return () => {
    cancelled = true
    clearTimeout(id)
  }
}

/** @param {{ id?: string, paperId?: string, paperLabel?: string } | null | undefined} paper */
function paperRowKey(paper) {
  return String(paper?.id || paper?.paperId || paper?.paperLabel || '').trim()
}

function lastOpenedOfficialPyqId() {
  return String(readOfficialPyqUi().openId ?? '').trim()
}

function lookupSavedPaperSummary(id) {
  const needle = String(id ?? '').trim()
  if (!needle) return null
  try {
    hydrateOfficialPyqPendingSummariesIfEmpty()
    return (
      listOfficialPyqPendingSummaries('all').find((p) => paperRowKey(p) === needle) ?? null
    )
  } catch {
    return null
  }
}

/**
 * @param {{ kind?: 'official' | 'other' | 'book', embedded?: boolean }} props
 *   other: "Upload any paper" — a named paper (class test, mock, another institute's paper) through
 *   the same upload, review, Approve, Hybrid AI fill and Publish.
 *   book: a book / question bank PDF read one page range at a time; each exercise is a paper here
 *   and publishes to the Question Bank only.
 *   embedded: shown inside the Upload page, which has its own heading.
 */
export default function OfficialPyqPending({ kind = 'official', embedded = false } = {}) {
  const bookMode = kind === 'book'
  const otherMode = kind === 'other'
  uiKey = bookMode ? BOOK_UI_KEY : otherMode ? ANY_PAPER_UI_KEY : OFFICIAL_PYQ_UI_KEY
  const [tick, setTick] = useState(0)
  const bump = useCallback(() => setTick((t) => t + 1), [])

  const [exam, setExam] = useState(
    /** @type {'jee-main' | 'jee-advanced' | 'neet'} */ (otherMode ? 'jee-main' : 'jee-advanced'),
  )
  const [year, setYear] = useState(() => (otherMode ? new Date().getFullYear() : 2024))
  const [otherPaperName, setOtherPaperName] = useState('')
  const [session, setSession] = useState('Paper 1')
  const [pyqDate, setPyqDate] = useState('2024-01-27')
  const [pyqShift, setPyqShift] = useState(1)
  const [sourceUrl, setSourceUrl] = useState('https://jeeadv.ac.in/archive.html')
  const [sourceLabel, setSourceLabel] = useState('Official JEE Advanced archive')
  const [paperLabel, setPaperLabel] = useState('')
  const [selectedId, setSelectedId] = useState(() => lastOpenedOfficialPyqId() || null)
  const [previewOpen, setPreviewOpen] = useState(() => Boolean(lastOpenedOfficialPyqId()))
  const [openedPaper, setOpenedPaper] = useState(() => {
    const id = lastOpenedOfficialPyqId()
    if (!id) return null
    return (
      lookupSavedPaperSummary(id) || {
        id,
        paperLabel: 'Paper',
        status: 'pending_review',
        exam: 'jee-advanced',
        questionCount: 0,
      }
    )
  })
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reParseBusy, setReParseBusy] = useState(false)
  const [healPdfBusy, setHealPdfBusy] = useState(false)
  const [answerFileBusy, setAnswerFileBusy] = useState(false)
  const [answerFilePct, setAnswerFilePct] = useState(0)
  const [instituteName, setInstituteName] = useState('')
  const [instituteBusy, setInstituteBusy] = useState(false)
  const [institutePct, setInstitutePct] = useState(0)
  const [qualityBusyId, setQualityBusyId] = useState('')
  const [errorLogOpen, setErrorLogOpen] = useState(false)
  const [errorLogOpenCount, setErrorLogOpenCount] = useState(() => {
    try {
      return countOpenAppErrors()
    } catch {
      return 0
    }
  })
  const [progressPct, setProgressPct] = useState(0)
  const [progressLabel, setProgressLabel] = useState('')
  /** Bumps on every onProgress so identical Gemini page labels still reset the stall timer. */
  const [progressBeat, setProgressBeat] = useState(0)
  const [rejectReason, setRejectReason] = useState('')
  const [extractSummary, setExtractSummary] = useState('')
  const [listError, setListError] = useState('')
  const [previewMeta, setPreviewMeta] = useState({ count: 0, filled: 0 })
  const [previewReload, setPreviewReload] = useState(0)
  const [cardEditTick, setCardEditTick] = useState(0)
  /** Files chosen, waiting for “how many questions?” before OCR starts. */
  const [pendingUpload, setPendingUpload] = useState(
    /** @type {{ files: File[], expectedCount: number | '', named: string } | null} */ (null),
  )
  const onPreviewMeta = useCallback((meta) => {
    setPreviewMeta({
      count: Number(meta?.count) || 0,
      filled: Number(meta?.filled) || 0,
    })
  }, [])
  const previewRef = useRef(null)
  const openPreviewIdRef = useRef(selectedId)
  openPreviewIdRef.current = selectedId
  const uploadAbortRef = useRef(/** @type {AbortController | null} */ (null))
  const uploadStalledRef = useRef(false)
  const uploadStalledMessageRef = useRef('')
  const reParseWatchdogRef = useRef(null)
  const reparseAbortRef = useRef(/** @type {AbortController | null} */ (null))
  const workGenRef = useRef(0)
  const ocrRestoreTriedRef = useRef('')
  const persistedHealRef = useRef('')

  function bumpWorkGen() {
    workGenRef.current += 1
    return workGenRef.current
  }

  function isWorkStale(gen) {
    return gen !== workGenRef.current
  }

  /** Fresh copy from IndexedDB after heal/re-parse saves. */
  function resolveFreshPaper(paperOrId) {
    const id =
      typeof paperOrId === 'object' && paperOrId != null
        ? String(paperOrId.id ?? '').trim()
        : String(paperOrId ?? '').trim()
    if (!id) return null
    return getOfficialPyqPendingPaper(id)
  }

  const openOfficialPaper = useCallback((paperOrId) => {
    const summary =
      paperOrId && typeof paperOrId === 'object' ? officialPyqPaperToSummary(paperOrId) : null
    const id = summary ? paperRowKey(summary) : String(paperOrId ?? '').trim()
    if (!id) return
    // Always refresh the row from the list/store — Approve updates storage, and a
    // stale openedPaper would keep showing Pending controls on the Approved tab.
    const opened =
      summary ||
      lookupSavedPaperSummary(id) || {
        id,
        paperLabel: 'Paper',
        status: 'pending_review',
        exam: 'jee-advanced',
        questionCount: 0,
      }
    if (id === selectedId) {
      setOpenedPaper(opened)
      setPreviewOpen((open) => !open)
      return
    }
    bumpWorkGen()
    setReParseBusy(false)
    setHealPdfBusy(false)
    setProgressPct(0)
    setProgressLabel('')
    setOpenedPaper(opened)
    const fresh = getOfficialPyqPendingPaper(id) || (paperOrId && typeof paperOrId === 'object' ? paperOrId : null)
    if (fresh?.exam === 'jee-main') {
      if (fresh.pyqDate) setPyqDate(String(fresh.pyqDate))
      if (fresh.pyqShift === 1 || fresh.pyqShift === 2) setPyqShift(fresh.pyqShift)
      if (fresh.year) setYear(Number(fresh.year) || year)
    }
    setSelectedId(id)
    setPreviewOpen(true)
    writeOfficialPyqUi({ openId: id })
  }, [selectedId, year])

  useEffect(() => {
    return () => resetOfficialPyqSplitWorker()
  }, [])

  useEffect(() => {
    const onCardChanged = (ev) => {
      const id = String(ev?.detail?.paperId ?? '')
      if (!id) return
      bump()
      setCardEditTick((n) => n + 1)
      setOpenedPaper((prev) => (prev?.id === id ? lookupSavedPaperSummary(id) || prev : prev))
    }
    window.addEventListener(OFFICIAL_PYQ_CARD_CHANGED_EVENT, onCardChanged)
    return () => window.removeEventListener(OFFICIAL_PYQ_CARD_CHANGED_EVENT, onCardChanged)
  }, [bump])

  useEffect(() => {
    if (otherMode) return undefined
    let cancelled = false
    ;(async () => {
      try {
        // Recover from IndexedDB before any public snapshot seed — LS quota used to
        // drop papers, then the 6-paper snapshot looked like “everything vanished”.
        const recovered = await restoreOfficialPyqPendingFromIdbIfNeeded()
        if (cancelled) return
        if (recovered?.recovered && recovered.count > 0) {
          setMessage(
            `Restored ${recovered.count} PYQ paper${recovered.count === 1 ? '' : 's'} from durable browser storage.`,
          )
          bump()
        }
        if (listOfficialPyqPendingSummaries('all').length > 0) return
        const result = await applyOfficialPyqPublicSnapshotOnce()
        if (cancelled || !result?.ok || result.skipped) return
        writeOfficialPyqUi({ filter: 'pending_review', openId: readOfficialPyqUi().openId })
        const loaded = Array.isArray(result.papers) ? result.papers : []
        const brief = loaded
          .map((p) => `${p.year || ''} ${p.session || 'Paper'} (${p.questionCount || 0} Q)`)
          .filter((s) => s.trim())
          .join(', ')
        setMessage(
          `Loaded stored papers into Pending approval` +
            (brief ? `: ${brief}` : '') +
            `. Not approved.`,
        )
        bump()
      } catch {
        /* snapshot optional */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [bump, otherMode])

  useEffect(() => {
    try {
      hydrateOfficialPyqPendingSummariesIfEmpty()
      void listOfficialPyqPendingSummaries('all')
      setListError('')
    } catch {
      setListError('Could not load — retry')
    }
    const savedId = lastOpenedOfficialPyqId()
    if (savedId) {
      const row = lookupSavedPaperSummary(savedId)
      if (row) setOpenedPaper(row)
      setSelectedId((cur) => cur || savedId)
      setPreviewOpen(true)
    }
    if (listOfficialPyqPendingSummaries('all').length) {
      bump()
      return undefined
    }
    let cancelled = false
    const run = () => {
      if (cancelled) return
      try {
        hydrateOfficialPyqPendingSummariesIfEmpty()
      } catch {
        /* Retry button still available */
      }
      if (!cancelled) bump()
    }
    const later =
      typeof requestIdleCallback === 'function'
        ? requestIdleCallback(run, { timeout: 2500 })
        : setTimeout(run, 400)
    return () => {
      cancelled = true
      if (typeof cancelIdleCallback === 'function' && typeof later === 'number') {
        cancelIdleCallback(later)
      } else {
        clearTimeout(later)
      }
    }
  }, [bump])

  useEffect(() => {
    if (picturesKeptThisSession) return undefined
    const timer = setTimeout(() => {
      picturesKeptThisSession = true
      void import('../utils/officialPyqOriginalCompare.js')
        .then(({ keepPaperPicturesLocal }) => keepPaperPicturesLocal())
        .then(() => import('../utils/mathpixLocalPictures.js'))
        .then(({ keepAllStoredMathpixPicturesLocal }) => keepAllStoredMathpixPicturesLocal())
        .catch(() => {})
    }, 4000)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!busy || !uploadAbortRef.current || progressPct < 60) return undefined
    const geminiPhase = /gemini|page\s+\d|rescue|retrying|gateway/i.test(String(progressLabel || ''))
    const afterOcr = !geminiPhase && isAfterOcrUploadLabel(progressLabel)
    const stallMs = geminiPhase ? UPLOAD_STALL_GEMINI_MS : afterOcr ? UPLOAD_STALL_AFTER_OCR_MS : UPLOAD_STALL_MS
    const stallMessage = geminiPhase
      ? UPLOAD_STALLED_GEMINI_MESSAGE
      : afterOcr
        ? UPLOAD_STALLED_AFTER_OCR_MESSAGE
        : UPLOAD_STALLED_MESSAGE
    const timer = setTimeout(() => {
      uploadStalledRef.current = true
      uploadStalledMessageRef.current = stallMessage
      uploadAbortRef.current?.abort()
      setError(stallMessage)
      setBusy(false)
      setProgressPct(0)
      setProgressLabel('')
    }, stallMs)
    return () => clearTimeout(timer)
  }, [busy, progressPct, progressLabel, progressBeat])

  useEffect(() => {
    if (!reParseBusy) {
      if (reParseWatchdogRef.current) {
        clearTimeout(reParseWatchdogRef.current)
        reParseWatchdogRef.current = null
      }
      return undefined
    }
    if (reParseWatchdogRef.current) return undefined
    reParseWatchdogRef.current = setTimeout(() => {
      reParseWatchdogRef.current = null
      reparseAbortRef.current?.abort()
      resetOfficialPyqSplitWorker()
      bumpWorkGen()
      const keep = peekOfficialPyqSplitKeep()
      const n = Number(keep?.count) || 0
      if (keep?.id && keep.questions?.length) {
        try {
          updateOfficialPyqPendingPaper(keep.id, { questions: keep.questions })
        } catch {
          /* still unlock */
        }
        setPreviewReload((x) => x + 1)
      }
      setMessage(
        n
          ? `Local split kept ${n} questions. Re-parse was stopped after ${Math.round(RE_PARSE_LOCAL_MS / 1000)}s. You can use tabs and Next.`
          : 'Re-parse took too long and was stopped. Your stored cards are still shown.',
      )
      setError('')
      setReParseBusy(false)
      setProgressPct(0)
      setProgressLabel('')
    }, RE_PARSE_LOCAL_MS + 2000)
    return undefined
  }, [reParseBusy])

  const pendingCount = useMemo(() => {
    void tick
    try {
      return countOfficialPyqPendingReview(kind)
    } catch {
      return 0
    }
  }, [tick, kind])

  const [mainDates, setMainDates] = useState(/** @type {string[]} */ ([]))
  const [formatPyqDate, setFormatPyqDate] = useState(
    /** @type {(d: string) => string} */ (() => (d) => d),
  )

  useEffect(() => {
    let cancelled = false
    import('../utils/pyqSlotMeta.js')
      .then(({ listPyqStyleSlots, uniquePyqDatesFromSlots, formatPyqDatePretty }) => {
        if (cancelled) return
        setMainDates(uniquePyqDatesFromSlots(listPyqStyleSlots('jee-main', year)))
        setFormatPyqDate(() => formatPyqDatePretty)
      })
      .catch(() => {
        if (!cancelled) setMainDates([])
      })
    return () => {
      cancelled = true
    }
  }, [year])

  const slots = useMemo(() => listOfficialPyqSourceSlots(exam, year), [exam, year])

  const selected =
    openedPaper && selectedId && String(openedPaper.id) === String(selectedId)
      ? openedPaper
      : selectedId
        ? { id: selectedId, paperLabel: 'Paper', status: 'pending_review', exam: 'jee-advanced', questionCount: 0 }
        : null

  useEffect(() => {
    if (!selectedId) return
    const paper =
      getOfficialPyqPendingPreviewPaper(selectedId) ||
      getOfficialPyqPendingPaper(selectedId) ||
      lookupSavedPaperSummary(selectedId)
    if (paper?.exam !== 'jee-main') return
    const date = String(paper.pyqDate || '').trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) setPyqDate(date)
    if (paper.pyqShift === 1 || paper.pyqShift === 2) setPyqShift(paper.pyqShift)
  }, [selectedId])

  const [approveBlockers, setApproveBlockers] = useState(/** @type {string[]} */ ([]))
  const [approveBusy, setApproveBusy] = useState(false)
  const [approveLabel, setApproveLabel] = useState('')
  const [approvePct, setApprovePct] = useState(0)

  useEffect(() => {
    if (!selectedId) {
      setOpenedPaper((prev) => (prev == null ? prev : null))
      setPreviewMeta((prev) => (prev.count || prev.filled ? { count: 0, filled: 0 } : prev))
    }
  }, [selectedId])

  const [extractionReport, setExtractionReport] = useState(null)

  const previewExpected = useMemo(() => {
    if (!selected) return 0
    const fromOcr = officialPyqExpectedTotal(selected)
    if (fromOcr >= 8) return fromOcr
    const stored = Number(selected.expectedQuestionCount)
    if (Number.isFinite(stored) && stored >= 8) return stored
    return 0
  }, [selected])

  useEffect(() => {
    if (!previewOpen || !selected || selected.status !== 'pending_review') {
      setApproveBlockers([])
      return
    }
    const filled = Number(previewMeta.filled) || 0
    const min = expectedMinOfficialPyqCount(selected.exam, isOtherPaper(selected))
    /** @type {string[]} */
    const errors = []
    if (!selected.aiReplicaPaper && !selected.factsConfirmedAt && !selected.adminFacts?.confirmedAt) {
      errors.push('Paper facts are not confirmed. Open “Paper facts”, check every row, and press Confirm.')
    }
    if (!filled) errors.push('Add at least one question before approving.')
    if (filled > 0 && filled < min) {
      errors.push(
        `Do not approve: found ${filled} question(s), need at least ${min} for a ${getOfficialPyqExamLabel(selected.exam)} paper.`,
      )
    }
    const expected = Number(previewExpected) || 0
    if (expected >= 8 && filled > 0 && filled < expected - 2) {
      errors.push(
        `Do not approve: ${filled} filled question(s), OCR/catalog shows ${expected}. Re-parse or add missing questions.`,
      )
    }
    if (
      selected.localQuality?.revision === LOCAL_QUALITY_REVISION &&
      selected.localQuality.passed === false
    ) {
      const nums = Array.isArray(selected.localQuality.failedGoTo)
        ? selected.localQuality.failedGoTo.slice(0, 24).join(', ')
        : ''
      errors.push(
        `Quality checked by local AI — not passed.${nums ? ` Go to Q ${nums}.` : ''} Do not approve.`,
      )
    } else if (selected.localQuality?.revision !== LOCAL_QUALITY_REVISION) {
      errors.push('Quality check by local AI has not passed.')
    }
    setApproveBlockers((prev) => {
      // Content-review Go-to-Q lines belong to the idle effect below; do not resurrect
      // a stale "math did not draw" banner when only paper/localQuality state changes.
      const content = prev.filter((line) => CARD_REVIEW_LINE.test(line))
      const qualityPassed =
        selected.localQuality?.revision === LOCAL_QUALITY_REVISION &&
        selected.localQuality?.passed === true
      const keptContent = qualityPassed
        ? content.filter((line) => !/The math did not draw/i.test(String(line)))
        : content
      return [...errors, ...keptContent]
    })
  }, [previewOpen, selected, previewMeta.filled, previewExpected])

  useEffect(() => {
    if (!previewOpen || !selectedId || selected?.status !== 'pending_review') return undefined
    let cancelled = false
    setApproveBlockers((prev) =>
      prev.filter((line) => !CARD_REVIEW_LINE.test(line)),
    )
    const cancelIdle = scheduleIdleWork(() => {
      Promise.all([
        import('../utils/officialPyqReviewFlags.js'),
        import('../utils/officialPyqCardAsShown.js'),
      ])
        .then(([{ officialPyqContentReviewMessages, officialPyqMissingListMessage }, { officialPyqCardAsShown }]) => {
          if (cancelled) return
          const preview = getOfficialPyqPendingPreviewPaper(selectedId)
          const qs = Array.isArray(preview?.questions) ? preview.questions : []
          const ocr =
            getOfficialPyqPendingOcrText(selectedId) || String(preview?.preparedText ?? '')
          // Same heal path as the preview card (adminEdited still gets OCR structure/math fixes).
          const shown = qs.map((q) => {
            try {
              return officialPyqCardAsShown(q, ocr).healed || q
            } catch {
              return q
            }
          })
          if (cancelled) return
          const missingList = officialPyqMissingListMessage(shown)
          const content = [
            ...officialPyqContentReviewMessages(shown),
            ...(missingList ? [missingList] : []),
          ]
          setApproveBlockers((prev) => {
            const kept = prev.filter((line) => !CARD_REVIEW_LINE.test(line))
            // Always replace prior Go-to-Q / marked-part lines — empty content clears a stale banner.
            return [...kept, ...content]
          })
          // A failed Approve left a Go-to-Q / missing-list line in `error`; clear when cards pass.
          if (!content.length) {
            setError((prev) =>
              /The math did not draw|missing List-I|match-the-column/i.test(String(prev || ''))
                ? ''
                : prev,
            )
          }
        })
        .catch(() => {})
    }, { timeoutMs: 700, fallbackMs: 60 })
    return () => {
      cancelled = true
      cancelIdle()
    }
    // Re-run after quality check / card edits so a cleared math-draw flag does not stick.
  }, [
    previewOpen,
    selectedId,
    selected?.status,
    selected?.localQuality?.checkedAt,
    selected?.localQuality?.passed,
    previewReload,
    cardEditTick,
    previewMeta.filled,
  ])

  useEffect(() => {
    let cancelled = false
    let timer = 0
    const step = () => {
      if (cancelled) return
      import('../utils/officialPyqLocalQuality.js')
        .then(async ({ checkNextPendingPaper, persistOfficialPyqQualityRun }) => {
          if (cancelled) return 'done'
          const { anyOfficialPyqUploadRepairActive } = await import('../utils/officialPyqUploadRepair.js')
          // An upload being repaired already runs these checks. Stay out of its way.
          if (anyOfficialPyqUploadRepairActive()) return 'wait'
          let result = checkNextPendingPaper()
          const { expandPendingOriginalOptionCrops } = await import('../utils/officialPyqCutOptionCrops.js')
          const expandedId = await expandPendingOriginalOptionCrops({ skip: anyOfficialPyqUploadRepairActive })
          if (expandedId) {
            const { getOfficialPyqPendingPaper } = await import('../utils/officialPyqPendingStore.js')
            const paper = getOfficialPyqPendingPaper(expandedId)
            if (paper) persistOfficialPyqQualityRun(paper)
            result = { ...(typeof result === 'object' && result ? result : {}), status: 'more', paperId: expandedId, changed: true }
          }
          return result
        })
        .then((result) => {
          if (cancelled || !result) return
          const status = typeof result === 'string' ? result : result.status
          if (status === 'wait') {
            timer = window.setTimeout(step, 5000)
            return
          }
          bump()
          if (result.paperId && result.paperId === openPreviewIdRef.current) {
            setPreviewReload((n) => n + 1)
          }
          setOpenedPaper((prev) => {
            if (!prev?.id) return prev
            return lookupSavedPaperSummary(prev.id) || prev
          })
          if (status === 'more') timer = window.setTimeout(step, 400)
        })
        .catch(() => {})
    }
    timer = window.setTimeout(step, 500)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [bump])

  useEffect(() => {
    let cancelled = false
    let timer = 0
    let changedId = ''
    const refresh = (final = false) => {
      timer = 0
      if (cancelled) return
      bump()
      if (final && changedId && changedId === openPreviewIdRef.current) {
        setPreviewReload((n) => n + 1)
        setCardEditTick((n) => n + 1)
      }
      setOpenedPaper((prev) => {
        if (!prev?.id) return prev
        return lookupSavedPaperSummary(prev.id) || prev
      })
    }
    const onRepair = (event) => {
      const detail = /** @type {CustomEvent} */ (event).detail || {}
      changedId = String(detail.paperId || '')
      if (detail.final) {
        if (timer) window.clearTimeout(timer)
        refresh(true)
      } else if (!timer) {
        timer = window.setTimeout(refresh, 1500)
      }
    }
    window.addEventListener('testvantage:official-pyq-upload-repair', onRepair)
    const resume = window.setTimeout(() => {
      if (cancelled || !isAdminLoggedIn()) return
      try {
        const saved = JSON.parse(localStorage.getItem('testvantage-official-pyq-upload-repair') || '{}')
        if (!Object.values(saved || {}).some((s) => s && ['queued', 'running'].includes(/** @type {any} */ (s).state))) return
      } catch {
        return
      }
      void import('../utils/officialPyqUploadRepair.js')
        .then(({ resumeOfficialPyqUploadRepairs }) => {
          if (!cancelled) resumeOfficialPyqUploadRepairs()
        })
        .catch(() => {})
    }, 1500)
    return () => {
      cancelled = true
      window.removeEventListener('testvantage:official-pyq-upload-repair', onRepair)
      window.clearTimeout(resume)
      if (timer) window.clearTimeout(timer)
    }
  }, [bump])

  const [missingSlots, setMissingSlots] = useState(/** @type {number[]} */ ([]))

  const filledPreviewCount = previewMeta.filled
  const siblingWithQuestions = useMemo(() => {
    if (!selected || filledPreviewCount > 0) return null
    try {
      return findOfficialPyqSiblingWithQuestions(selected)
    } catch {
      return null
    }
  }, [selected, filledPreviewCount, tick])
  const publishGaps = useMemo(() => {
    if (!selected || selected.status !== 'approved') return null
    try {
      return officialPyqPublishGaps(getOfficialPyqPendingPreviewPaper(selected.id))
    } catch {
      return null
    }
  }, [selected, tick, previewReload])

  useEffect(() => {
    if (!previewOpen || !selectedId) return undefined
    let cancelled = false
    const exam = selected?.exam
    const session = selected?.session
    const cancel = scheduleIdleWork(
      () => {
        if (cancelled) return
        const preview = getOfficialPyqPendingPreviewPaper(selectedId)
        let qs = Array.isArray(preview?.questions) ? preview.questions : []
        if (countFilledOfficialPyqQuestions(qs) < 8) {
          const recovered = recoverOfficialPyqQuestionsFromStore(selectedId)
          if (countFilledOfficialPyqQuestions(recovered) >= 8) {
            qs = recovered
            setPreviewMeta({
              count: recovered.length,
              filled: countFilledOfficialPyqQuestions(recovered),
            })
            try {
              updateOfficialPyqPendingPaper(selectedId, { questions: recovered })
              setPreviewReload((x) => x + 1)
            } catch {
              /* keep showing recovered cards */
            }
          } else if (
            (preview?.hasOcr || paperHasStoredOcr(preview)) &&
            ocrRestoreTriedRef.current !== selectedId
          ) {
            ocrRestoreTriedRef.current = selectedId
            void import('../utils/officialPyqLocalReparse.js')
              .then(async ({ reExtractOfficialPyqPendingPaperLocalAsync, officialPyqStoredOcrTextLocal }) => {
                if (cancelled) return
                const paper = getOfficialPyqPendingPaper(selectedId)
                const ocr = officialPyqStoredOcrTextLocal(paper)
                if (!paper || ocr.length < 80) return
                if (paperIsApprovedOrPublished(paper) || paper.returnedFromPublished === true) return
                const result = await reExtractOfficialPyqPendingPaperLocalAsync(paper, {
                  yieldFn: yieldToUi,
                })
                if (cancelled || !result?.ok) return
                setPreviewReload((x) => x + 1)
                bump()
              })
              .catch(() => {
                /* stored OCR restore is best-effort */
              })
          }
        }
        const ocrText =
          getOfficialPyqPendingOcrText(selectedId) || String(preview?.preparedText ?? '')
        const expected =
          Number(previewExpected) >= 8
            ? Number(previewExpected)
            : officialPyqExpectedTotal({
                exam,
                session,
                expectedQuestionCount: preview?.expectedQuestionCount,
                questions: qs,
                preparedText: ocrText,
                uploadConfirmedExpected: preview?.uploadConfirmedExpected ?? selected?.uploadConfirmedExpected,
                paperFacts: preview?.paperFacts ?? selected?.paperFacts,
                adminFacts: preview?.adminFacts ?? selected?.adminFacts,
              }) ||
              Number(preview?.expectedQuestionCount) ||
              0
        setMissingSlots(listOfficialPyqMissingSlots(qs, expected))
        setExtractionReport(
          buildLiteExtractionSummary({
            ocrText,
            questions: qs,
            exam,
            session,
            uploadConfirmedExpected: preview?.uploadConfirmedExpected ?? selected?.uploadConfirmedExpected,
            expectedQuestionCount: preview?.expectedQuestionCount ?? selected?.expectedQuestionCount,
          }),
        )
        if (
          (preview?.hasOcr || paperHasStoredOcr(preview) || paperHasStoredOcr(selected)) &&
          persistedHealRef.current !== selectedId
        ) {
          persistedHealRef.current = selectedId
          void import('../utils/officialPyqLocalReparse.js')
            .then(async ({
              healAndPersistOfficialPyqPaper,
              officialPyqNeedsAutoResplit,
              reExtractOfficialPyqPendingPaperLocalAsync,
            }) => {
              if (cancelled) return
              const paper = getOfficialPyqPendingPaper(selectedId)
              if (!paper) return
              if (paperIsApprovedOrPublished(paper) || paper.returnedFromPublished === true) return
              if (
                paper.localQuality?.passed === true &&
                (paper.localQuality?.sameCheck === 'banner-v1' ||
                  paper.localQuality?.sameCheck === 'banner-v2' ||
                  paper.localQuality?.sameCheck === 'banner-v3') &&
                paper.localQuality?.revision === LOCAL_QUALITY_REVISION
              ) {
                return
              }
              const status = String(paper.status)
              const rebuildThisSlot =
                status === 'pending_review' || status === 'rejected'
              if (rebuildThisSlot && officialPyqNeedsAutoResplit(paper)) {
                const rebuilt = await reExtractOfficialPyqPendingPaperLocalAsync(paper, {
                  yieldFn: yieldToUi,
                })
                if (cancelled) return
                if (rebuilt?.ok && rebuilt.changed !== false) {
                  setPreviewReload((x) => x + 1)
                  bump()
                  return
                }
              }
              const result = healAndPersistOfficialPyqPaper(paper)
              let changed = Boolean(result?.changed)
              // FIITJEE booklet: restore Mathpix from notes when preparedText is PDF font junk,
              // then fill any still-missing slots (never from unreadable PDF text).
              if (!cancelled && String(paper.exam) === 'jee-main') {
                try {
                  const {
                    healMissingOfficialPyqSlots,
                    repairOfficialPyqBookletFromMathpixNotes,
                  } = await import('../utils/officialPyqInstituteSolutions.js')
                  const repaired = repairOfficialPyqBookletFromMathpixNotes(selectedId)
                  if (repaired?.ok && repaired.repaired) changed = true
                  const healed = await healMissingOfficialPyqSlots(selectedId)
                  if (healed?.ok && healed.added > 0) changed = true
                } catch {
                  /* nonfatal */
                }
              }
              if (cancelled || !changed) return
              setPreviewReload((x) => x + 1)
              bump()
            })
            .catch(() => {
              if (persistedHealRef.current === selectedId) persistedHealRef.current = ''
            })
        }
      },
      { timeoutMs: 800, fallbackMs: 280 },
    )
    return () => {
      cancelled = true
      cancel()
    }
  }, [previewOpen, selectedId, selected?.exam, selected?.session, previewMeta.count, previewExpected, tick])

  const canReExtractStoredText = Boolean(selected && (selected.hasOcr || paperHasStoredOcr(selected)))

  useEffect(() => {
    if (!selected) {
      setExtractSummary('')
      return
    }
    setExtractSummary(extractSummaryFromNotes(selected.notes))
  }, [selected])

  // Auto re-split on open runs async (see selectedId effect) so row click stays responsive.

  async function refreshSourcesFromApi() {
    setBusy(true)
    setError('')
    setMessage('')
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), API_FETCH_MS)
    try {
      const res = await fetch(`${API_BASE}/api/official-pyq/sources`, { signal: ctl.signal })
      if (!res.ok) throw new Error('Could not load official source list from the server.')
      const data = await res.json()
      setMessage(
        `Official source list ready (${data.slotCount ?? data.slots?.length ?? 0} slots). Download papers from the links below — we do not scrape coaching sites.`,
      )
    } catch (e) {
      setError(
        e instanceof Error && e.name === 'AbortError'
          ? 'Could not load — retry'
          : e instanceof Error
            ? e.message
            : 'Server source list unavailable — you can still use the curated list on this page.',
      )
    } finally {
      clearTimeout(timer)
      setBusy(false)
    }
  }

  function addSlotShell(slotId) {
    setError('')
    setMessage('')
    const slot = slots.find((s) => s.id === slotId) || listOfficialPyqSourceSlots().find((s) => s.id === slotId)
    if (!slot) {
      setError('Source slot not found.')
      return
    }
    const existing = findOfficialPyqPendingBySourceSlot(slot.id)
    if (existing) {
      if (existing.status === 'rejected') {
        writeOfficialPyqUi({ filter: 'rejected' })
      } else if (existing.status === 'approved' || existing.status === 'published') {
        writeOfficialPyqUi({ filter: existing.status })
      } else {
        writeOfficialPyqUi({ filter: 'pending_review' })
      }
      openOfficialPaper(existing)
      if (existing.status === 'pending_review') {
        setMessage(`“${existing.paperLabel}” is already in Pending approval.`)
      } else if (existing.status === 'rejected') {
        setMessage(
          `“${existing.paperLabel}” is in Rejected. Use Remove from list below to clear it, or import a new file to start over.`,
        )
      } else if (existing.status === 'approved') {
        setMessage(`“${existing.paperLabel}” is already approved. Fill tags, answers, and solutions, then Publish.`)
      } else {
        setMessage(`“${existing.paperLabel}” is already published.`)
      }
      bump()
      return
    }
    const paper = pendingPaperFromSourceSlot(slot, [])
    openOfficialPaper(paper)
    setMessage(
      `Added “${paper.paperLabel}” to Pending approval (0 questions). Download the official PDF, then import JSON/CSV questions into this paper.`,
    )
    bump()
  }

  function onUploadFile(ev) {
    const picked = [...(ev.target.files || [])].filter(Boolean).slice(0, 6)
    ev.target.value = ''
    if (!picked.length) return
    const file = picked[0]
    const named =
      otherPaperName.replace(/\s+/g, ' ').trim() ||
      String(file.name || '')
        .replace(/\.[^.]+$/, '')
        .replace(/_+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    if (otherMode && !named) {
      setError('Type the name of this paper first.')
      return
    }
    if (otherMode && named !== otherPaperName) setOtherPaperName(named)
    const sitting = !otherMode ? parseOfficialPyqMainSittingFromFiles(picked) : null
    if (sitting) {
      setExam('jee-main')
      setYear(sitting.year)
      setPyqDate(sitting.pyqDate)
      setPyqShift(sitting.pyqShift)
      setSourceUrl('https://jeemain.nta.ac.in/')
      setSourceLabel('Official NTA JEE Main')
      setPaperLabel('')
    }
    // Confirm paper size before the long OCR / Gemini step so landing count matches facts.
    const examNow = sitting ? 'jee-main' : exam
    const yearNow = sitting ? sitting.year : year
    const def = defaultUploadExpectedQuestionCount(examNow, session, yearNow)
    setError('')
    setMessage('')
    const token = Date.now()
    setPendingUpload({
      token,
      files: picked,
      expectedCount: def > 0 ? def : '',
      named,
      planNote: sitting
        ? `JEE Main ${sitting.year} · ${sitting.pyqDate} · Shift ${sitting.pyqShift}`
        : '',
      hasHindiOnly: false,
      serverHints: [],
      sitting,
    })
    import('../utils/uploadPipelineManifest.js')
      .then(async ({ buildOfficialPyqUploadManifest, classifyPdfWithServer, describeUploadManifestPlan }) => {
        const quick = buildOfficialPyqUploadManifest(picked)
        const quickNote = describeUploadManifestPlan(quick)
        if (quickNote) {
          setPendingUpload((cur) => (cur && cur.token === token ? { ...cur, planNote: quickNote } : cur))
        }
        const hints = await Promise.all(picked.map((f) => classifyPdfWithServer(f)))
        const refined = buildOfficialPyqUploadManifest(picked, [], hints)
        const refinedNote = describeUploadManifestPlan(refined)
        setPendingUpload((cur) =>
          cur && cur.token === token
            ? {
                ...cur,
                serverHints: hints,
                planNote: refinedNote || cur.planNote,
                hasHindiOnly: Boolean(refined.hasHindiOnly),
              }
            : cur,
        )
      })
      .catch(() => {
        /* pre-classify is optional */
      })
  }

  function cancelPendingUpload() {
    setPendingUpload(null)
  }

  async function confirmPendingUpload() {
    const pending = pendingUpload
    if (!pending?.files?.length || busy) return
    const confirmed = Math.floor(Number(pending.expectedCount) || 0)
    if (!(confirmed >= 1)) {
      setError('Enter how many questions this paper has (for example 51 for Advanced).')
      return
    }
    const sitting = pending.sitting || null
    const examNow = sitting ? 'jee-main' : exam
    const yearNow = sitting ? sitting.year : year
    const pyqDateNow = sitting ? sitting.pyqDate : pyqDate
    const pyqShiftNow = sitting ? sitting.pyqShift : pyqShift
    if (
      !otherMode &&
      examNow === 'jee-main' &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(String(pyqDateNow || '')) || Number(String(pyqDateNow).slice(0, 4)) !== Number(yearNow))
    ) {
      setError(`The exam date (${pyqDateNow || 'not set'}) does not match the year ${yearNow}. Correct the date or the year before uploading.`)
      return
    }
    const picked = pending.files
    const named = pending.named
    let file = picked[0]
    setPendingUpload(null)
    const uploadCtl = new AbortController()
    uploadAbortRef.current = uploadCtl
    uploadStalledRef.current = false
    uploadStalledMessageRef.current = ''
    setBusy(true)
    setError('')
    setMessage('')
    setProgressPct(2)
    setProgressLabel(picked.length > 1 ? `Starting ${picked.length} parts…` : 'Starting…')
    try {
      const [{ importFilesToPending }, { formatOfficialPyqExtractSummary, formatOfficialPyqProgress }] =
        await Promise.all([
          import('../utils/officialPyqImportFile.js'),
          loadOfficialPyqExtractHelpers(),
        ])
      // JEE Main is date + shift only — never store Advanced-style "Paper 1".
      const mainSession =
        examNow === 'jee-main' ? jeeMainSessionFromDate(pyqDateNow) || undefined : session
      const mainLabel =
        examNow === 'jee-main' && !String(paperLabel || '').trim()
          ? jeeMainPaperLabel(yearNow, pyqDateNow, pyqShiftNow, formatPyqDate)
          : paperLabel
      const countMeta =
        confirmed >= 8
          ? { expectedQuestionCount: confirmed, uploadConfirmedExpected: confirmed }
          : { expectedQuestionCount: confirmed }
      const uploadMeta = otherMode
        ? {
            paperKind: 'other',
            paperName: named,
            exam,
            year,
            session: '',
            sourceUrl: '',
            sourceLabel: '',
            paperLabel: named,
            uploadServerHints: pending.serverHints,
            ...countMeta,
          }
        : {
            exam: examNow,
            year: yearNow,
            session: examNow === 'jee-main' ? mainSession : session,
            pyqDate: examNow === 'jee-main' ? pyqDateNow : undefined,
            pyqShift: examNow === 'jee-main' ? pyqShiftNow : undefined,
            sourceUrl: examNow === 'jee-main' ? 'https://jeemain.nta.ac.in/' : sourceUrl,
            sourceLabel: examNow === 'jee-main' ? 'Official NTA JEE Main' : sourceLabel,
            paperLabel: mainLabel,
            uploadServerHints: pending.serverHints,
            ...countMeta,
          }
      const { paper, summary, cloudNote, manifest } = await importFilesToPending(picked, uploadMeta, {
        signal: uploadCtl.signal,
        onProgress: (pct, label) => {
          if (uploadStalledRef.current) return
          const formatted = formatOfficialPyqProgress(pct, label)
          if (formatted.pct >= 0) setProgressPct(formatted.pct)
          if (formatted.label) setProgressLabel(formatted.label)
          setProgressBeat((n) => n + 1)
        },
      })
      file = picked[manifest?.primaryFileIndex ?? 0] || file
      let originalNote = ''
      if (paper?.id && /\.(pdf|png|jpe?g|webp)$/i.test(String(file.name || ''))) {
        // Auto-fix compares with this file, so it must be stored before the paper opens.
        setProgressLabel('Storing the original paper for Compare…')
        // A helper restart mid-upload dropped 2025 P2's original; without it Auto-fix cannot read missing keys or figures.
        const { uploadOfficialPyqOriginal, uploadOfficialPyqOriginalParts, officialPyqOriginalParts } =
          await import('../utils/officialPyqOriginalCompare.js')
        const originalParts = officialPyqOriginalParts(picked, manifest, paper)
        let storeError = null
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            if (originalParts) {
              await uploadOfficialPyqOriginalParts(paper.id, originalParts.files, originalParts.pictureIds)
            } else {
              await uploadOfficialPyqOriginal(paper.id, file)
            }
            storeError = null
            break
          } catch (err) {
            storeError = err
            await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)))
          }
        }
        if (!storeError && paper?.id) {
          try {
            const { getOfficialPyqOriginalStatus } = await import('../utils/officialPyqOriginalCompare.js')
            const { updateOfficialPyqPendingPaper } = await import('../utils/officialPyqPendingStore.js')
            const status = await getOfficialPyqOriginalStatus(paper.id)
            if (Array.isArray(status?.parts) && status.parts.length) {
              updateOfficialPyqPendingPaper(paper.id, { originalParts: status.parts })
            }
          } catch {
            /* quality still runs; repair reads the helper again */
          }
        }
        if (storeError) {
          originalNote = ` The original paper (${file.name}) could not be stored for Compare, so Auto-fix cannot read missing answers or figures from it. Open this paper and press “Attach original PDF”.`
          const storedFileName = file.name
          const storageError = storeError instanceof Error ? storeError.message : String(storeError)
          void import('../utils/officialPyqPipelineErrors.js')
            .then((m) => m.recordPipelineUploadFailure({
              paperId: paper.id,
              fileName: storedFileName,
              error: storageError,
              step: 'Storing the original paper',
            }))
            .catch(() => {})
        }
      }
      // Every upload repairs flagged questions in the background, after the original PDF is stored.
      // The paper opens at once; closing its preview does not stop the repair.
      if (paper?.id && String(paper.status || '') === 'pending_review') {
        try {
          const { startOfficialPyqUploadRepair } = await import('../utils/officialPyqUploadRepair.js')
          void startOfficialPyqUploadRepair(paper.id, {
            reason: 'upload',
            onHeal: (heal) => {
              if (!heal || heal.skipped || !heal.ok) return
              bump()
              if (heal.stemsFilled || heal.figuresFilled) {
                setMessage((prev) =>
                  [
                    String(prev || '').trim(),
                    heal.note ||
                      `Auto-filled ${heal.stemsFilled || 0} empty stem(s) and ${heal.figuresFilled || 0} missing figure(s) from the saved PDF.`,
                  ]
                    .filter(Boolean)
                    .join(' '),
                )
              }
            },
          })
        } catch {
          /* the saved paper can still be repaired from the Pending list */
        }
      }
      openOfficialPaper(paper)
      setExtractSummary(extractSummaryFromNotes(paper.notes) || (summary ? formatOfficialPyqExtractSummary(summary) : ''))
      const expected =
        Number(paper.uploadConfirmedExpected) ||
        Number(paper.expectedQuestionCount) ||
        paper.questions.length
      const min = expectedMinOfficialPyqCount(examNow, otherMode)
      const partsNote = picked.length > 1 ? ` Merged ${picked.length} files.` : ''
      const countNote =
        confirmed >= 8
          ? ` (you confirmed ${confirmed} for this paper)`
          : ''
      if (paper.questions.length < min) {
        setError(
          `Found only ${paper.questions.length} question(s)${countNote}; target is ${expected}. Do not approve if under ${min}. Use Re-parse stored OCR if the PDF text was saved, or upload again. If this was an institute solutions booklet, try “Add institute solutions” on a paper upload instead.`,
        )
        setMessage((cloudNote || '') + partsNote + originalNote)
      } else if (confirmed >= 8 && paper.questions.length !== confirmed) {
        const under = paper.questions.length < confirmed
        setError(
          under
            ? `Landed ${paper.questions.length} question(s); you confirmed ${confirmed}. Under-count — check the PDF or Re-parse. Do not approve until the count matches.`
            : `Landed ${paper.questions.length} question(s); you confirmed ${confirmed}. Extra cards should have been trimmed — open the paper and run Quality check.`,
        )
        setMessage((cloudNote || '') + partsNote + originalNote)
      } else {
        setError('')
        setMessage(
          `Imported ${paper.questions.length} question(s) into Pending approval — not published yet.${countNote}.${cloudNote ? ` ${cloudNote}` : ''}${partsNote}${originalNote}`,
        )
      }
      bump()
      setProgressPct(0)
      setProgressLabel('')
    } catch (e) {
      const cancelled = uploadCtl.signal.aborted && !uploadStalledRef.current
      if (!cancelled) {
        const uploadError = uploadStalledRef.current
          ? uploadStalledMessageRef.current || UPLOAD_STALLED_MESSAGE
          : e instanceof Error ? e.message : String(e)
        const failedFile = file?.name || ''
        void import('../utils/officialPyqPipelineErrors.js')
          .then((m) => m.recordPipelineUploadFailure({ fileName: failedFile, error: uploadError }))
          .catch(() => {})
      }
      if (uploadStalledRef.current) {
        setError(uploadStalledMessageRef.current || UPLOAD_STALLED_MESSAGE)
      } else {
        try {
          const { formatOfficialPyqUploadError } = await loadOfficialPyqExtractHelpers()
          setError(formatOfficialPyqUploadError(e, {}))
        } catch {
          setError(e instanceof Error ? e.message : 'Upload failed.')
        }
      }
      setProgressPct(0)
      setProgressLabel('')
    } finally {
      if (uploadAbortRef.current === uploadCtl) uploadAbortRef.current = null
      setBusy(false)
    }
  }

  async function onApprove() {
    if (!selected || approveBusy) return
    setError('')
    setMessage('')
    setApproveBusy(true)
    setApproveLabel('Starting…')
    setApprovePct(2)
    await yieldToUi()
    try {
      const { approveOfficialPyqPaperAsync } = await loadOfficialPyqApproval()
      const result = await approveOfficialPyqPaperAsync(selected.id, {
        onProgress: (pct, label) => {
          setApprovePct(pct)
          setApproveLabel(label)
        },
        yieldFn: yieldToUi,
      })
      if (!result.ok) {
        const msg = result.errors.join(' ') || 'Could not approve.'
        setError(msg)
        requestAnimationFrame(() => {
          previewRef.current
            ?.querySelector('[data-testid="official-pyq-approve-error"]')
            ?.scrollIntoView({ block: 'center' })
        })
        return
      }
      // Storage is already Approved — refresh the open row so Hybrid AI / Publish show
      // instead of leaving the Pending “Reviewed — Approve” controls stuck on screen.
      const next =
        getOfficialPyqPendingPaper(selected.id) ||
        result.paper ||
        { ...selected, status: 'approved' }
      writeOfficialPyqUi({ filter: 'approved', openId: selected.id })
      setOpenedPaper(officialPyqPaperToSummary(next))
      setPreviewOpen(true)
      setMessage(
        `Approved ${result.questionCount} question(s). Students do not see them yet. Next: fill tags, answers, and solutions (by hand or with Hybrid AI), then press Publish.`,
      )
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not approve.')
    } finally {
      setApproveBusy(false)
      setApproveLabel('')
      setApprovePct(0)
    }
  }

  function onReserveMissingSlots() {
    if (!selected) return
    const preview = getOfficialPyqPendingPreviewPaper(selected.id)
    const qs = Array.isArray(preview?.questions) ? preview.questions : []
    const expected = previewExpected || officialPyqExpectedTotal(preview || selected)
    const missing = listOfficialPyqMissingSlots(qs, expected)
    if (!missing.length) return
    const reserved = reserveOfficialPyqMissingSlots(qs, expected, selected.id)
    updateOfficialPyqPendingPaper(selected.id, {
      questions: reserved,
      expectedQuestionCount: expected,
    })
    setPreviewReload((n) => n + 1)
    setMessage(
      `Reserved ${missing.length} empty slot(s) on this paper (Q${missing.join(', Q')}). Fill them later. Do not Approve until every slot has a real question.`,
    )
    bump()
  }

  async function onReExtractStoredText() {
    if (!selected || reParseBusy) return
    const gen = bumpWorkGen()
    setReParseBusy(true)
    setError('')
    setMessage('Re-parsing stored OCR…')
    setProgressPct(5)
    setProgressLabel('Starting…')
    await yieldToUi()
    await yieldToUi()
    const reparseCtl = new AbortController()
    reparseAbortRef.current = reparseCtl
    try {
      setProgressPct(10)
      setProgressLabel('Reading stored OCR…')
      await yieldToUi()
      const { reExtractOfficialPyqPendingPaperLocalAsync, officialPyqStoredOcrTextLocal } =
        await import('../utils/officialPyqLocalReparse.js')
      const { expectedPyqTargetFromOcrLite, localOfficialPyqReparseAcceptable } =
        await import('../utils/pyqOcrCountLite.js')
      let paperNow = resolveFreshPaper(selected) || selected
      const storedOcr = officialPyqStoredOcrTextLocal(paperNow) || ''
      const target = expectedPyqTargetFromOcrLite(paperNow.exam, storedOcr)
      setProgressPct(28)
      setProgressLabel('Re-splitting stored OCR (local)…')
      await yieldToUi()
      if (isWorkStale(gen)) return
      const localResult = await reExtractOfficialPyqPendingPaperLocalAsync(paperNow, {
        yieldFn: yieldToUi,
        signal: reparseCtl.signal,
        onProgress: (pct, label) => {
          if (pct >= 0) setProgressPct(Math.max(28, Math.min(94, pct)))
          if (label) setProgressLabel(label)
        },
      })
      if (isWorkStale(gen)) return
      if (localResult.ok) {
        const previousCount = localResult.previousCount ?? paperNow.questions?.length ?? 0
        setPreviewReload((n) => n + 1)
        paperNow = resolveFreshPaper(paperNow) || paperNow
        const count = localResult.count
        const acceptable = localOfficialPyqReparseAcceptable(count, target, paperNow.exam, previousCount)
        setMessage(
          acceptable
            ? `Re-parsed ${count} question(s) from stored OCR (was ${previousCount}). Local split done. Tags, answers, and solutions are filled after you approve.`
            : `Re-parsed ${count} question(s) from stored OCR (was ${previousCount}). Review the count before approving.`,
        )
        if (count < expectedMinOfficialPyqCount(paperNow.exam, isOtherPaper(paperNow))) {
          setError(
            `Do not approve: found ${count} question(s), need at least ${expectedMinOfficialPyqCount(paperNow.exam, isOtherPaper(paperNow))} for a ${getOfficialPyqExamLabel(paperNow.exam)} paper (OCR shows ~${target}). Re-upload the official PDF or try Re-parse again.`,
          )
        } else if (target > 0 && Math.abs(count - target) > 2) {
          setError(
            `Split has ${count} card(s) but OCR markers show ~${target}. Do not Approve until the count matches. Try Re-parse stored OCR again.`,
          )
        } else {
          setError('')
        }
        if (acceptable) {
          bump()
          setProgressLabel('Done (local split)')
          setProgressPct(100)
          await yieldToUi()
          return
        }
        setProgressLabel('Local count off — Gemini flash-lite fallback…')
        setProgressPct(72)
        await yieldToUi()
        const { reExtractOfficialPyqPendingPaperWithGeminiTimed } = await import(
          '../utils/officialPyqApproval.js'
        )
        const geminiResult = await reExtractOfficialPyqPendingPaperWithGeminiTimed(paperNow, {
          signal: reparseCtl.signal,
          timeoutMs: 25_000,
          overallTimeoutMs: 28_000,
          onProgress: (pct, label) => {
            if (pct >= 0) setProgressPct(Math.max(72, Math.min(94, pct)))
            if (label) setProgressLabel(label)
          },
        })
        if (isWorkStale(gen)) return
        if (geminiResult.ok) {
          setPreviewReload((n) => n + 1)
          const gCount = geminiResult.count
          setMessage(
            geminiResult.usedGemini
              ? `Local split needed help. Gemini flash-lite fallback saved ${gCount} question(s).`
              : `Re-parsed ${gCount} question(s) locally. Gemini not used.`,
          )
          if (gCount < expectedMinOfficialPyqCount(paperNow.exam, isOtherPaper(paperNow))) {
            setError(
              `Do not approve: found ${gCount} question(s), need at least ${expectedMinOfficialPyqCount(paperNow.exam, isOtherPaper(paperNow))}.`,
            )
          } else {
            setError('')
          }
          bump()
        } else if (geminiResult.error) {
          setError(geminiResult.error)
        }
        setProgressLabel('Done')
        setProgressPct(100)
        await yieldToUi()
        return
      }
      if (localResult.error) {
        setError(localResult.error)
        return
      }
      setError('Re-parse did not return questions from stored OCR.')
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        if (!isWorkStale(gen)) {
          const keep = peekOfficialPyqSplitKeep()
          const n = Number(keep?.count) || 0
          if (keep?.id && keep.questions?.length) {
            try {
              updateOfficialPyqPendingPaper(keep.id, { questions: keep.questions })
            } catch {
              /* unlock anyway */
            }
            setPreviewReload((x) => x + 1)
          }
          setMessage(
            n
              ? `Local split kept ${n} questions. Re-parse was stopped. You can use tabs and Next.`
              : 'Re-parse was stopped. Your previous cards are still shown.',
          )
          setError('')
        }
        return
      }
      const msg = e instanceof Error ? e.message : 'Re-parse failed.'
      if (e instanceof Error && e.code === 'REPARSE_OVERALL_TIMEOUT') {
        setError(`${msg} Do not Approve.`)
      } else if (/port 3001|API server|GEMINI_API_KEY|not reachable/i.test(msg)) {
        setError(
          'Re-parse uses the stored OCR on this computer only. Press F5 and try Re-parse stored OCR again.',
        )
      } else {
        setError(msg)
      }
    } finally {
      reparseCtl.abort()
      reparseAbortRef.current = null
      resetOfficialPyqSplitWorker()
      setReParseBusy(false)
      if (!isWorkStale(gen)) {
        setProgressPct(0)
        setProgressLabel('')
      }
    }
  }

  /** Mathpix the stored original PDF and fill empty stems / missing figures only. */
  async function onHealGapsFromSavedPdf() {
    if (!selected || healPdfBusy || reParseBusy) return
    const gen = bumpWorkGen()
    setHealPdfBusy(true)
    setError('')
    setMessage('Fixing gaps from the saved PDF (Mathpix)…')
    setProgressPct(4)
    setProgressLabel('Checking saved PDF…')
    await yieldToUi()
    try {
      const { healOfficialPyqGapsFromSavedPdf } = await import('../utils/officialPyqHealFromSavedPdf.js')
      const result = await healOfficialPyqGapsFromSavedPdf(selected.id, {
        onProgress: (pct, label) => {
          if (isWorkStale(gen)) return
          if (pct >= 0) setProgressPct(Math.max(4, Math.min(99, pct)))
          if (label) setProgressLabel(label)
        },
      })
      if (isWorkStale(gen)) return
      if (!result?.ok) {
        setError(result?.error || 'Could not fix gaps from the saved PDF.')
        setMessage('')
        return
      }
      const next = resolveFreshPaper(selected.id) || result.paper
      if (next) {
        setOpenedPaper(officialPyqPaperToSummary(next))
        setPreviewReload((n) => n + 1)
        setCardEditTick((n) => n + 1)
      }
      setMessage(result.note || 'Saved-PDF gap fix finished.')
      if (result.stillEmpty) {
        setError(
          `${result.stillEmpty} empty slot(s) still need a clearer Mathpix file (Re-parse alone cannot invent missing Physics pages).`,
        )
      } else {
        setError('')
      }
      bump()
    } catch (e) {
      if (isWorkStale(gen)) return
      setError(e instanceof Error ? e.message : 'Could not fix gaps from the saved PDF.')
      setMessage('')
    } finally {
      setHealPdfBusy(false)
      if (!isWorkStale(gen)) {
        setProgressPct(0)
        setProgressLabel('')
      }
    }
  }

  async function onReject() {
    if (!selected) return
    setError('')
    setMessage('')
    try {
      const { rejectOfficialPyqPaper } = await loadOfficialPyqApproval()
      const result = rejectOfficialPyqPaper(selected.id, rejectReason)
      if (!result.ok) {
        setError(result.error || 'Could not reject.')
        return
      }
      setMessage(
        'Rejected — not in student PYQ. It moved to the Rejected tab. Use Delete permanently when you are done with it.',
      )
      setRejectReason('')
      writeOfficialPyqUi({ filter: 'rejected', openId: null })
      setPreviewOpen(false)
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save rejection.')
    }
  }

  async function onReturnRejectedToPending() {
    if (!selected || selected.status !== 'rejected') return
    setError('')
    setMessage('')
    try {
      const { returnOfficialPyqPaperToPending } = await loadOfficialPyqApproval()
      const result = returnOfficialPyqPaperToPending(selected.id)
      if (!result.ok) {
        setError(result.error || 'Could not move this paper back to Pending approval.')
        return
      }
      const next = result.paper || { ...selected, status: 'pending_review' }
      writeOfficialPyqUi({ filter: 'pending_review', openId: selected.id })
      setOpenedPaper(officialPyqPaperToSummary(next))
      setPreviewOpen(true)
      setMessage(`“${next.paperLabel}” is back in Pending approval. Review it, then Approve only if it looks right.`)
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not move this paper back to Pending approval.')
    }
  }

  /** Answers and / or solutions printed in a separate file (answer-key PDF or solutions booklet). */
  async function onAnswerFile(ev) {
    const rawFiles = [...(ev.target.files || [])].filter(Boolean).slice(0, 3)
    const { orderFilesBySubjectPart } = await import('../utils/uploadPipelineManifest.js')
    const files = orderFilesBySubjectPart(rawFiles)
    ev.target.value = ''
    if (!files.length || !selected || answerFileBusy) return
    const paperId = selected.id
    setAnswerFileBusy(true)
    setError('')
    setMessage('')
    setAnswerFilePct(2)
    try {
      const { applyAnswerFileToOfficialPyqPaper, readAnswerFileText } = await import('../utils/officialPyqAnswerFile.js')
      const { joinOrderedOcrParts } = await import('../utils/uploadPipelineManifest.js')
      /** @type {string[]} */
      const parts = []
      for (let i = 0; i < files.length; i += 1) {
        const text = await readAnswerFileText(files[i], (p) => {
          const slice = 100 / files.length
          setAnswerFilePct(Math.max(2, Math.min(95, Math.round(i * slice + (Number(p) || 0) * (slice / 100)))))
        })
        if (text) parts.push(String(text))
      }
      const text = joinOrderedOcrParts(...parts)
      const fileName = files.length === 1 ? files[0].name : files.map((f) => f.name).join(' + ')
      const result = applyAnswerFileToOfficialPyqPaper(paperId, text, { fileName })
      if (!result.ok) {
        setError(result.error)
        return
      }
      if (result.paper?.status === 'pending_review' || result.paper?.status === 'approved') {
        const { persistOfficialPyqQualityRun } = await import('../utils/officialPyqLocalQuality.js')
        const { clearPoorInstituteSolutionsForHybrid } = await import('../utils/officialPyqInstituteSolutions.js')
        const fresh = getOfficialPyqPendingPaper(paperId)
        if (fresh) persistOfficialPyqQualityRun(fresh)
        // Same as Quality check: heal solutions from this answer PDF, clear unreadable leftovers.
        clearPoorInstituteSolutionsForHybrid(paperId)
      }
      const left = result.noAnswer.length
        ? ` Still no answer: Q ${result.noAnswer.slice(0, 12).join(', ')}${result.noAnswer.length > 12 ? ' …' : ''} — Hybrid AI can fill them after Approve.`
        : ' Every question now has an answer.'
      const partsNote = files.length > 1 ? ` Merged ${files.length} parts.` : ''
      setMessage(
        result.unchanged
          ? `“${fileName}” matches the answers already on this paper. Nothing new to add.${left}${partsNote}`
          : `Read “${fileName}”: ${result.answers} answer(s) and ${result.solutions} solution(s) put on the questions, quality-checked, marked as printed on the paper.${left}${partsNote}`,
      )
      setPreviewReload((n) => n + 1)
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the answer file.')
    } finally {
      setAnswerFileBusy(false)
      setAnswerFilePct(0)
    }
  }

  /** A coaching institute's solutions PDF: fills answers and solutions, the official key wins. */
  async function onInstituteFile(ev) {
    const files = [...(ev.target.files || [])].filter(Boolean).slice(0, 3)
    ev.target.value = ''
    if (!files.length || !selected || instituteBusy) return
    const institute = (instituteName || selected.instituteSolutions?.institute || '').trim()
    if (!institute) {
      setError('Type the institute name first (for example Allen or Resonance), then choose the PDF.')
      return
    }
    const paperId = selected.id
    setInstituteBusy(true)
    setError('')
    setMessage('')
    setInstitutePct(2)
    try {
      const { addInstituteSolutionsToOfficialPyqPaper } = await import('../utils/officialPyqInstituteSolutions.js')
      const result = await addInstituteSolutionsToOfficialPyqPaper(paperId, files, institute, (p) =>
        setInstitutePct(Math.max(2, Math.min(95, Number(p) || 0))),
      )
      if (!result.ok) {
        setError(result.error)
        return
      }
      if (result.paper?.status === 'pending_review' || result.paper?.status === 'approved') {
        const { persistOfficialPyqQualityRun } = await import('../utils/officialPyqLocalQuality.js')
        const fresh = getOfficialPyqPendingPaper(paperId)
        if (fresh) persistOfficialPyqQualityRun(fresh)
      }
      setMessage(result.note)
      setOpenedPaper((prev) => (prev?.id === paperId ? lookupSavedPaperSummary(paperId) || prev : prev))
      setPreviewReload((n) => n + 1)
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the institute solutions.')
    } finally {
      setInstituteBusy(false)
      setInstitutePct(0)
    }
  }

  /** Separate from Quality check — Mathpix re-read of the stored institute PDF (does not hang “Checking…”). */
  async function onRereadInstituteMathpix() {
    if (!selected || instituteBusy || qualityBusyId) return
    const institute = (instituteName || selected.instituteSolutions?.institute || '').trim()
    if (!institute) {
      setError('Type the institute name first, then re-read with Mathpix.')
      return
    }
    const paperId = selected.id
    setInstituteBusy(true)
    setError('')
    setMessage('Re-reading institute solutions with Mathpix…')
    setInstitutePct(2)
    try {
      const { rereadStoredInstituteSolutions, clearPoorInstituteSolutionsForHybrid } = await import(
        '../utils/officialPyqInstituteSolutions.js'
      )
      const reread = await rereadStoredInstituteSolutions(paperId, institute, (p) =>
        setInstitutePct(Math.max(2, Math.min(95, Number(p) || 0))),
      )
      clearPoorInstituteSolutionsForHybrid(paperId)
      const fresh = getOfficialPyqPendingPaper(paperId)
      if (fresh?.status === 'pending_review' || fresh?.status === 'approved') {
        const { persistOfficialPyqQualityRun } = await import('../utils/officialPyqLocalQuality.js')
        persistOfficialPyqQualityRun(fresh)
      }
      setOpenedPaper((prev) => (prev?.id === paperId ? lookupSavedPaperSummary(paperId) || prev : prev))
      setPreviewReload((n) => n + 1)
      bump()
      if (reread?.ok === false) {
        setError(reread.error || 'Mathpix re-read of institute PDF failed.')
        setMessage(
          'Institute Mathpix re-read did not finish — add the institute PDF again, or use Hybrid AI for leftover empty solutions.',
        )
      } else {
        const cleared = Number(reread?.clearedPoor || 0)
        setMessage(
          `${reread?.note || 'Institute solutions re-read with Mathpix.'} Hybrid AI should only fill leftover empty solutions (${cleared ? `${cleared} cleared as unreadable` : 'gaps only'}).`,
        )
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not re-read institute solutions.')
    } finally {
      setInstituteBusy(false)
      setInstitutePct(0)
    }
  }

  /** Save JEE Main date / shift on an already uploaded paper (from the Date / Shift controls above). */
  function onSavePyqDateShift() {
    if (!selected || selected.exam !== 'jee-main' || isOtherPaper(selected)) return
    if (selected.status === 'published') {
      setError('Unpublish first, then change the exam date or shift.')
      return
    }
    const date = String(pyqDate || '').trim()
    const shift = pyqShift === 1 || pyqShift === 2 ? pyqShift : 1
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setError('Pick or type a valid exam date (YYYY-MM-DD).')
      return
    }
    const y = Number(String(date).slice(0, 4)) || selected.year || year
    const sess = jeeMainSessionFromDate(date)
    const label = jeeMainPaperLabel(y, date, shift, formatPyqDate)
    const next = updateOfficialPyqPendingPaper(selected.id, {
      pyqDate: date,
      pyqShift: shift,
      // Drop leftover "Paper 1" from older uploads; Main uses January/April session or blank.
      session: sess || '',
      paperLabel: label,
      year: y,
    })
    if (!next) {
      setError('Could not save the exam date.')
      return
    }
    setOpenedPaper(officialPyqPaperToSummary(next))
    setMessage(`Saved exam date ${formatPyqDate(date)} · Shift ${shift}.`)
    setError('')
    bump()
  }

  /** @param {'other_institute' | 'own'} [audience] who an uploaded other paper is for */
  async function onPublish(audience) {
    if (!selected || selected.status !== 'approved' || approveBusy) return
    if (!isAdminLoggedIn()) {
      setError('Only an admin can publish a paper.')
      return
    }
    const other = isOtherPaper(selected)
    const book = isBookPaper(selected)
    const warn = !other
      ? `Publish “${selected.paperLabel}”? Every question gets its final Question ID and students can use the paper.`
      : book
        ? `Publish “${selected.paperLabel}” to the Question Bank? Its questions are tagged with the book, chapter and exercise. No test is made for students.`
        : audience === 'own'
        ? `Publish “${selected.paperLabel}” as your own paper? Its questions go to the Question Bank, and students see the whole paper under Tests.`
        : `Publish “${selected.paperLabel}” as another institute's paper? Its questions go to the Question Bank and are served to students, but students never see the paper itself.`
    if (typeof window !== 'undefined' && !window.confirm(warn)) return
    setError('')
    setMessage('')
    setApproveBusy(true)
    setApproveLabel('Starting…')
    setApprovePct(2)
    await yieldToUi()
    try {
      const { publishOfficialPyqPaperAsync, validateOfficialPyqForPublish } = await loadOfficialPyqApproval()
      const preview = getOfficialPyqPendingPaper(selected.id) || selected
      const early = validateOfficialPyqForPublish(preview)
      if (!early.ok) {
        setError(early.errors.join(' ') || 'Could not publish.')
        return
      }
      const result = await publishOfficialPyqPaperAsync(selected.id, {
        audience,
        onProgress: (pct, label) => {
          setApprovePct(pct)
          setApproveLabel(label)
        },
        yieldFn: yieldToUi,
      })
      if (!result.ok) {
        setError(result.errors.join(' ') || 'Could not publish.')
        return
      }
      writeOfficialPyqUi({ filter: 'published', openId: selected.id })
      setOpenedPaper(officialPyqPaperToSummary({ ...selected, status: 'published' }))
      setMessage(
        !other
          ? `Published ${result.pyqCount} question(s) to PYQ and ${result.bankCount} to Question Bank, each with its final Question ID. Students can use them under Prepare → PYQ.`
          : book
            ? `Published ${result.bankCount} question(s) to the Question Bank, tagged “${selected.bookName || selected.paperLabel}”.`
            : audience === 'own'
            ? `Published ${result.bankCount} question(s) to the Question Bank. Students see the whole paper under Tests. Students in a class see it after you assign it to their class.`
            : `Published ${result.bankCount} question(s) to the Question Bank. Students get these questions in practice; the paper itself is not shown to them.`,
      )
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not publish.')
    } finally {
      setApproveBusy(false)
      setApproveLabel('')
      setApprovePct(0)
    }
  }

  async function onUnpublishToApproved() {
    if (!selected || selected.status !== 'published') return
    if (!isAdminLoggedIn()) {
      setError('Only an admin can unpublish a paper.')
      return
    }
    const warn =
      `Unpublish “${selected.paperLabel}”? Students stop seeing it. It goes back to Approved with the same questions, answers, and Question IDs, so you can fix tags and Publish again.`
    if (typeof window !== 'undefined' && !window.confirm(warn)) return
    setError('')
    setMessage('')
    try {
      const { unpublishOfficialPyqPaper } = await loadOfficialPyqApproval()
      const result = unpublishOfficialPyqPaper(selected.id)
      if (!result.ok) {
        setError(result.error || 'Could not unpublish.')
        return
      }
      const next = result.paper || { ...selected, status: 'approved' }
      writeOfficialPyqUi({ filter: 'approved', openId: selected.id })
      setOpenedPaper(officialPyqPaperToSummary(next))
      setPreviewOpen(true)
      setMessage(
        `Unpublished “${next.paperLabel}”. It is Approved again` +
          (result.pyqRemoved || result.bankRemoved
            ? ` (removed ${result.pyqRemoved || 0} from the student test and ${result.bankRemoved || 0} from the bank).`
            : '.'),
      )
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not unpublish.')
    }
  }

  async function onSendApprovedToPending() {
    if (!selected || selected.status !== 'approved') return
    if (!isAdminLoggedIn()) {
      setError('Only an admin can send an approved paper back for review.')
      return
    }
    const warn =
      `Send “${selected.paperLabel}” back for review? It returns to Pending with the same questions. This does not re-extract or change List rows.`
    if (typeof window !== 'undefined' && !window.confirm(warn)) return
    setError('')
    setMessage('')
    try {
      const { unapproveOfficialPyqPaper } = await loadOfficialPyqApproval()
      const result = unapproveOfficialPyqPaper(selected.id)
      if (!result.ok) {
        setError(result.error || 'Could not send it back.')
        return
      }
      const next = result.paper || { ...selected, status: 'pending_review' }
      writeOfficialPyqUi({ filter: 'pending_review', openId: selected.id })
      setOpenedPaper(officialPyqPaperToSummary(next))
      setPreviewOpen(true)
      setMessage(`Sent “${next.paperLabel}” back for review. It is in Pending with the same questions.`)
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send it back.')
    }
  }

  const onDeleteSitting = useCallback(async (paper) => {
    if (!paper) return
    const warn =
      paper.status === 'rejected'
        ? `Delete “${paper.paperLabel}” from this list for good? Student PYQ is not touched.`
        : `Remove “${paper.paperLabel}” from this approval list? Student PYQ and the question bank stay as they are.`
    if (typeof window !== 'undefined' && !window.confirm(warn)) return
    setError('')
    setMessage('')
    try {
      const { dismissOfficialPyqSitting } = await loadOfficialPyqApproval()
      // List summaries can omit the JEE Main date and shift used to identify the sitting.
      const full = (paper.id && getOfficialPyqPendingPaper(paper.id)) || paper
      const result = dismissOfficialPyqSitting(full)
      if (!result.ok) {
        setError(result.error || 'Could not delete.')
        return
      }
      setSelectedId(null)
      const label =
        paper.status === 'rejected'
          ? `Deleted “${paper.paperLabel}” permanently.`
          : `Removed “${paper.paperLabel}” from your approval queue.`
      setMessage(
        result.removed > 1
          ? `${label} (${result.removed} duplicate rows cleared.)`
          : label,
      )
      bump()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete sitting.')
    }
  }, [bump])

  function attachQuestionsToSelected(file) {
    if (!selected || selected.status !== 'pending_review') {
      setError('Select a pending paper first.')
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    file
      .text()
      .then(async (text) => {
        const { parsePyqJson, parsePyqCsv } = await import('../utils/pyqImport.js')
        const name = file.name.toLowerCase()
        const questions = name.endsWith('.csv') ? parsePyqCsv(text) : parsePyqJson(text)
        if (!questions.length) throw new Error('No questions in file.')
        updateOfficialPyqPendingPaper(selected.id, {
          questions: questions.map((q, i) => ({
            ...q,
            answerSource: q.answerSource || (q.correctIndex != null ? 'from_paper' : 'unknown'),
            solutionSource: q.solutionSource || (q.solution ? 'from_paper' : undefined),
            provenance: `${selected.sourceLabel}${selected.sourceUrl ? ` · ${selected.sourceUrl}` : ''}`,
            pyqSlot: q.pyqSlot ?? i + 1,
          })),
        })
        setMessage(`Attached ${questions.length} question(s) to “${selected.paperLabel}”. Still pending approval.`)
        setPreviewReload((n) => n + 1)
        bump()
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Attach failed.'))
      .finally(() => setBusy(false))
  }

  return (
    <div className="page official-pyq-page">
      <header className="page-header">
        {embedded ? null : (
          <h1>{bookMode ? 'Book / question bank PDF' : otherMode ? 'Upload any paper' : 'Approve PYQ papers'}</h1>
        )}
        {bookMode ? (
          <p className="form-hint">
            Upload a whole book or question bank PDF. It is kept on this computer and read{' '}
            <strong>one page range at a time</strong>. Each exercise (and the solved examples) becomes a paper below
            that goes through the same steps as PYQ papers: Quality check, Auto-fix, Compare with the pages,{' '}
            <strong>Reviewed — Approve</strong>, <strong>Hybrid AI</strong> fill, then <strong>Publish</strong> to
            the <Link to="/question-bank">Question Bank</Link> only, tagged with the book, chapter and exercise.
          </p>
        ) : otherMode ? (
          <p className="form-hint">
            Upload any question paper that is not a previous-year (PYQ) paper. It follows the same steps as PYQ:{' '}
            <strong>Reviewed — Approve</strong>, then <strong>Hybrid AI</strong> fills answers, solutions and tags,
            then <strong>Publish</strong>. At Publish you choose: <strong>another institute&apos;s paper</strong>{' '}
            (students get its questions, never the whole paper) or <strong>our own paper</strong> (students also see
            the whole paper under <Link to="/tests">Tests</Link>).
          </p>
        ) : (
          <p className="form-hint">
            Upload a <strong>PYQ</strong> — previous-year paper from NTA / JEE Advanced, or an institute PYQ booklet
            with solutions. <strong>Reviewed — Approve</strong> checks a paper; then fill tags, answers, and
            solutions; then <strong>Publish</strong> sends it to student <Link to="/pyq">PYQ Bank</Link> and Question
            Bank. When an official NTA PDF is available, you may attach it for record / Compare (optional).
          </p>
        )}
        <p className="form-hint">
          <Link to="/pyq">PYQ Bank</Link>
          {' · '}
          <Link to="/question-bank">Question Bank</Link>
          {' · '}
          <span className="bank-review-badge bank-review-badge-needs-review">
            {pendingCount} pending approval
          </span>
        </p>
      </header>

      {error && <p className="upload-error">{error}</p>}
      {message && <p className="form-hint upload-success-hint">{message}</p>}

      {otherMode || bookMode ? null : (
      <section className="card official-pyq-portals">
        <h2>Official portals</h2>
        <ul className="cc-official-ref-list">
          {OFFICIAL_PYQ_PORTALS.map((p) => (
            <li key={p.id}>
              <a href={p.url} target="_blank" rel="noreferrer noopener">
                {p.label}
              </a>
              <span className="cc-sub"> — {p.note}</span>
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={refreshSourcesFromApi}>
          Refresh source list from server
        </button>
      </section>
      )}

      {bookMode ? (
        <Suspense fallback={<p className="form-hint">Loading book reader…</p>}>
          <BookIngestPanel
            onImported={(paperIds) => {
              bump()
              const first = paperIds.map((id) => lookupSavedPaperSummary(id)).find(Boolean)
              if (first) openOfficialPaper(first)
            }}
          />
        </Suspense>
      ) : (
      <section className="card official-pyq-import">
        <h2>1. Import into pending bank</h2>
        <div className="pyq-paper-setup-grid">
          {otherMode ? (
            <label className="pyq-paper-setup-wide">
              Paper name
              <input
                type="text"
                value={otherPaperName}
                onChange={(e) => setOtherPaperName(e.target.value)}
                placeholder="e.g. Allen Major Test 3 (empty = file name)"
              />
            </label>
          ) : null}
          <label>
            Exam
            <select
              value={exam}
              onChange={(e) => {
                const next = /** @type {'jee-main' | 'jee-advanced' | 'neet'} */ (e.target.value)
                setExam(next)
                if (next === 'jee-main') {
                  setSourceUrl('https://jeemain.nta.ac.in/')
                  setSourceLabel('Official NTA JEE Main')
                } else if (next === 'jee-advanced') {
                  setSourceUrl('https://jeeadv.ac.in/archive.html')
                  setSourceLabel('Official JEE Advanced archive')
                } else if (next === 'neet') {
                  setSourceUrl('https://exams.nta.ac.in/NEET/')
                  setSourceLabel('Official NTA NEET')
                }
              }}
            >
              {OFFICIAL_PYQ_EXAMS.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Year
            <input
              type="number"
              min={2000}
              max={2100}
              value={year}
              onChange={(e) => {
                const nextYear = Number(e.target.value) || year
                setYear(nextYear)
                if (
                  !otherMode &&
                  exam === 'jee-main' &&
                  Number.isInteger(nextYear) &&
                  nextYear >= 2000 &&
                  nextYear <= 2100 &&
                  /^\d{4}-\d{2}-\d{2}$/.test(pyqDate)
                ) {
                  const nextDate = `${nextYear}${pyqDate.slice(4)}`
                  const parsed = new Date(`${nextDate}T00:00:00Z`)
                  if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === nextDate) {
                    setPyqDate(nextDate)
                  }
                }
              }}
            />
          </label>
          {!otherMode && exam === 'jee-main' ? (
            <label>
              Date of exam
              <select
                value={mainDates.includes(pyqDate) ? pyqDate : ''}
                onChange={(e) => {
                  if (e.target.value) setPyqDate(e.target.value)
                }}
              >
                <option value="">Pick from list…</option>
                {mainDates.map((d) => (
                  <option key={d} value={d}>
                    {formatPyqDate(d)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {!otherMode && exam === 'jee-main' ? (
            <label>
              Or type date
              <input
                type="date"
                value={/^\d{4}-\d{2}-\d{2}$/.test(pyqDate) ? pyqDate : ''}
                onChange={(e) => {
                  const v = e.target.value
                  if (v) setPyqDate(v)
                }}
                data-testid="official-pyq-date-input"
              />
            </label>
          ) : null}
          {!otherMode && exam === 'jee-main' ? (
            <label>
              Shift
              <select value={String(pyqShift)} onChange={(e) => setPyqShift(Number(e.target.value))}>
                <option value="1">Shift 1</option>
                <option value="2">Shift 2</option>
              </select>
            </label>
          ) : null}
          {!otherMode && exam === 'jee-advanced' ? (
            <label>
              Paper
              <select value={session} onChange={(e) => setSession(e.target.value)}>
                <option value="Paper 1">Paper 1</option>
                <option value="Paper 2">Paper 2</option>
              </select>
            </label>
          ) : null}
          {otherMode ? null : (
          <>
          <label className="pyq-paper-setup-wide">
            Source label
            <input
              type="text"
              value={sourceLabel}
              onChange={(e) => setSourceLabel(e.target.value)}
              placeholder="Official NTA…"
            />
          </label>
          <label className="pyq-paper-setup-wide">
            Official link
            <input type="url" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} />
          </label>
          <label className="pyq-paper-setup-wide">
            Paper label (optional)
            <input
              type="text"
              value={paperLabel}
              onChange={(e) => setPaperLabel(e.target.value)}
              placeholder="Auto from exam + year"
            />
          </label>
          </>
          )}
        </div>

        {otherMode ? (
          <p className="form-hint">
            Upload the paper as PDF, Word, JSON or CSV. It stays <strong>Pending approval</strong> until you
            approve it, and students see nothing until you publish. Answers and solutions printed on the paper are
            kept; Hybrid AI can fill the rest after you approve.
          </p>
        ) : (
        <p className="form-hint">
          <strong>1. Exam + year + paper</strong> — set these first (Advanced Paper 1/2, or Main date + shift).
          {' '}
          <strong>2. Paper PDF</strong> — download from{' '}
          <a href="https://jeemain.nta.ac.in/" target="_blank" rel="noreferrer">
            jeemain.nta.ac.in
          </a>{' '}
          (JEE Main) or the Advanced archive, then choose the file here. We ask you to confirm how many
          questions the paper has <em>before</em> reading starts (Advanced is usually 51).
          {' '}
          <strong>3. Solutions</strong> — if answers/solutions are in a separate institute PDF, upload the
          paper first, then use “Add institute solutions”. If solutions are split into Physics / Chemistry /
          Maths PDFs, select all three at once (max 3).
          {' '}
          <strong>4. Hybrid AI</strong> — fills only leftover empty tags/answers/solutions after Approve.
          {' '}
          Do not approve a JEE Advanced paper under 40 questions (full paper ~51).
          {' '}
          <strong>Keep safe:</strong> papers also save in durable browser storage (IndexedDB). Still use
          Cursor’s browser at 127.0.0.1 — clearing site data will wipe them.
        </p>
        )}
        <Suspense fallback={<p className="form-hint">Loading OCR options…</p>}>
          <OcrOutputFormatPicker id="official-pyq-ocr-format" />
        </Suspense>

        {pendingUpload && !busy ? (
          <div className="official-pyq-upload-facts" data-testid="official-pyq-upload-facts">
            <p className="official-pyq-upload-facts-title">
              Before we read the PDF — confirm how many questions this paper has
            </p>
            <p className="form-hint">
              File{pendingUpload.files.length > 1 ? 's' : ''}:{' '}
              {pendingUpload.files.map((f) => f.name).join(' + ')}
            </p>
            {pendingUpload.planNote ? <p className="form-hint">{pendingUpload.planNote}</p> : null}
            {pendingUpload.hasHindiOnly ? (
              <p className="form-hint" role="alert">
                Warning: one of these PDFs looks Hindi-only. Upload the English (or English + Hindi) PDF instead.
              </p>
            ) : null}
            <label>
              Total questions on the paper
              <input
                type="number"
                min={1}
                max={400}
                value={pendingUpload.expectedCount}
                onChange={(e) => {
                  const t = e.target.value.trim()
                  setPendingUpload((p) =>
                    p
                      ? {
                          ...p,
                          expectedCount: t === '' ? '' : Number(t) || '',
                        }
                      : p,
                  )
                }}
                data-testid="official-pyq-upload-expected-count"
              />
            </label>
            <p className="form-hint">{uploadExpectedCountHint(exam, year)}</p>
            {!otherMode && (pendingUpload.sitting || exam === 'jee-main') && Number(String((pendingUpload.sitting?.pyqDate || pyqDate) || '').slice(0, 4)) !== Number(pendingUpload.sitting?.year || year) ? (
              <p className="form-hint" role="alert">
                The exam date ({pendingUpload.sitting?.pyqDate || pyqDate || 'not set'}) does not match the year {pendingUpload.sitting?.year || year}. Correct the date or the year before uploading.
              </p>
            ) : null}
            <div className="official-pyq-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={confirmPendingUpload}>
                Confirm and upload
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={cancelPendingUpload}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="official-pyq-actions">
            <label className="btn btn-primary btn-sm">
              {busy
                ? progressLabel || 'Working…'
                : otherMode
                  ? 'Upload paper + solutions PDF / Word / JSON / CSV (1–6 files)'
                  : 'Upload official PDF + solutions / 3 subject PDFs (1–6 files)'}
              <input
                type="file"
                accept=".pdf,.doc,.docx,.json,.csv,application/pdf,application/json,text/csv,image/*"
                hidden
                multiple
                disabled={busy}
                onChange={onUploadFile}
              />
            </label>
          </div>
        )}
        {busy || reParseBusy || healPdfBusy ? (
          <p className="official-pyq-progress" role="status">
            {progressLabel ||
              (healPdfBusy
                ? 'Fixing gaps from saved PDF…'
                : reParseBusy
                  ? 'Re-parsing stored OCR…'
                  : 'Working…')}{' '}
            {Math.round(progressPct)}%
          </p>
        ) : null}

        {!otherMode && slots.length > 0 && (
          <div className="official-pyq-slots">
            <h3>Curated year slots</h3>
            <ul>
              {slots.map((s) => (
                <li key={s.id}>
                  <strong>{s.paperLabel}</strong>
                  <span className="cc-sub"> — {s.sourceLabel}</span>
                  <div className="official-pyq-slot-actions">
                    <a href={s.sourceUrl} target="_blank" rel="noreferrer noopener" className="btn btn-ghost btn-sm">
                      Open official page
                    </a>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => addSlotShell(s.id)}>
                      Add empty pending slot
                    </button>
                  </div>
                  <p className="form-hint">{s.downloadHint}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
      )}

      <OfficialPyqKnownUploadErrors />

      <div className="official-pyq-actions" style={{ margin: '0.5rem 0 1rem' }}>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="official-pyq-error-log"
          onClick={() => {
            try {
              setErrorLogOpenCount(countOpenAppErrors())
            } catch {
              /* ignore */
            }
            setErrorLogOpen(true)
          }}
        >
          Error log{errorLogOpenCount > 0 ? ` (${errorLogOpenCount} open)` : ''}
        </button>
        <span className="form-hint">
          Quality check, Compare, upload, and user reports are saved here so the same problem is harder to miss twice.
        </span>
      </div>
      <AppErrorLogPanel
        open={errorLogOpen}
        onClose={() => {
          setErrorLogOpen(false)
          try {
            setErrorLogOpenCount(countOpenAppErrors())
          } catch {
            /* ignore */
          }
        }}
      />

      <section className="card official-pyq-list">
        <h2>2. Review &amp; approve</h2>
        {listError ? (
          <p className="upload-error">
            {listError}{' '}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setListError('')
                try {
                  hydrateOfficialPyqPendingSummariesIfEmpty()
                  void listOfficialPyqPendingSummaries('all')
                } catch {
                  setListError('Could not load — retry')
                }
                setTick((t) => t + 1)
              }}
            >
              Retry
            </button>
          </p>
        ) : null}
        <OfficialPyqTabList
          kind={kind}
          uiKey={uiKey}
          selectedId={selectedId}
          listTick={tick}
          onOpen={openOfficialPaper}
          onDelete={onDeleteSitting}
          qualityBusyId={qualityBusyId}
          onQualityFix={(summary) => {
            // Local quality only — never await Mathpix here (that hung “Checking…”).
            // Saved-PDF gap fill may start in the background when safe (empty stems /
            // missing figures + stored PDF + not already tried for those gaps).
            const id = String(summary?.id || '')
            if (!id || qualityBusyId) return
            const paper = getOfficialPyqPendingPaper(id)
            if (!paper || paper.status === 'published') return
            if (paper.status === 'approved' && !isAdminLoggedIn()) return
            setQualityBusyId(id)
            setError('')
            void (async () => {
              try {
                const { instituteSolutionLooksLikeRawPdf } = await import('../utils/instituteSolutionsParse.js')
                const { clearPoorInstituteSolutionsForHybrid } = await import(
                  '../utils/officialPyqInstituteSolutions.js'
                )
                const { persistOfficialPyqQualityRun } = await import('../utils/officialPyqLocalQuality.js')
                try {
                  const { getOfficialPyqOriginalStatus } = await import('../utils/officialPyqOriginalCompare.js')
                  const status = await getOfficialPyqOriginalStatus(id)
                  if (Array.isArray(status?.parts) && status.parts.length) {
                    updateOfficialPyqPendingPaper(id, { originalParts: status.parts })
                  }
                } catch {
                  /* local quality still runs on the saved cards */
                }
                let fresh = getOfficialPyqPendingPaper(id) || paper
                persistOfficialPyqQualityRun(fresh)
                const cleared = clearPoorInstituteSolutionsForHybrid(id)
                fresh = getOfficialPyqPendingPaper(id) || fresh
                if (cleared?.cleared && (fresh.status === 'pending_review' || fresh.status === 'approved')) {
                  persistOfficialPyqQualityRun(fresh)
                }
                bump()
                if (openPreviewIdRef.current === id) setPreviewReload((n) => n + 1)
                setOpenedPaper((prev) =>
                  prev?.id === id ? lookupSavedPaperSummary(id) || prev : prev,
                )
                const rawPdfSols = (fresh.questions || []).some((q) =>
                  instituteSolutionLooksLikeRawPdf(q?.solution),
                )
                setMessage(
                  rawPdfSols
                    ? 'Quality check finished (questions + solutions). Some solutions still look like raw PDF letters — use “Re-read institute with Mathpix” or add the answer/solutions PDF again. Hybrid AI fills only leftovers.'
                    : 'Quality check and local fix finished for questions and solutions (same PDF or a separate answer/institute PDF). Unreadable solutions were cleared for Hybrid AI gap-fill.',
                )
                // Fire-and-forget: do not await Mathpix (keeps Checking… local).
                // The same background repair as upload then cuts printed structures and wrong-page pictures.
                if (String(fresh.status || '') === 'pending_review') {
                  void import('../utils/officialPyqUploadRepair.js')
                    .then(({ startOfficialPyqUploadRepair }) =>
                      startOfficialPyqUploadRepair(id, {
                        reason: 'quality',
                        onHeal: (heal) => {
                      if (!heal || heal.skipped || !heal.ok) return
                      bump()
                      if (openPreviewIdRef.current === id) setPreviewReload((n) => n + 1)
                      setOpenedPaper((prev) =>
                        prev?.id === id ? lookupSavedPaperSummary(id) || prev : prev,
                      )
                      if (heal.stemsFilled || heal.figuresFilled) {
                        setMessage((prev) =>
                          [
                            String(prev || '').trim(),
                            heal.note ||
                              `Auto-filled ${heal.stemsFilled || 0} empty stem(s) and ${heal.figuresFilled || 0} missing figure(s) from the saved PDF.`,
                          ]
                            .filter(Boolean)
                            .join(' '),
                        )
                      }
                        },
                      }),
                    )
                    .catch(() =>
                      // Gap filling still runs when the repair module cannot load.
                      import('../utils/officialPyqHealFromSavedPdf.js').then(({ maybeAutoHealOfficialPyqGapsFromSavedPdf }) =>
                        maybeAutoHealOfficialPyqGapsFromSavedPdf(id, { reason: 'quality' }),
                      ),
                    )
                    .catch(() => {
                      /* background gap-fill optional */
                    })
                }
              } catch {
                setError('Quality check could not finish. Try again.')
              } finally {
                setQualityBusyId('')
              }
            })()
          }}
        />
      </section>

      {selectedId ? (
        <section className="card official-pyq-preview-panel" hidden={!previewOpen}>
            <div
              ref={previewRef}
              className="official-pyq-inline-review official-pyq-preview"
              tabIndex={-1}
              aria-live="polite"
            >
              {selected ? (
                <>
                    <h3>Preview — {paperListTitle(selected)}</h3>
                    {!isOtherPaper(selected) &&
                    selected.exam === 'jee-main' &&
                    (selected.status === 'pending_review' ||
                      (selected.status === 'approved' && isAdminLoggedIn())) ? (
                      <div className="official-pyq-actions" data-testid="official-pyq-edit-date">
                        <p className="form-hint">
                          JEE Main exam date and shift (change if needed, then Save). Current:{' '}
                          {selected.pyqDate ? formatPyqDate(String(selected.pyqDate)) : 'not set'}
                          {selected.pyqShift ? ` · Shift ${selected.pyqShift}` : ''}.
                        </p>
                        <label className="official-pyq-edit-field">
                          Date{' '}
                          <input
                            type="date"
                            value={/^\d{4}-\d{2}-\d{2}$/.test(pyqDate) ? pyqDate : ''}
                            onChange={(e) => {
                              if (e.target.value) setPyqDate(e.target.value)
                            }}
                            disabled={busy || approveBusy}
                          />
                        </label>
                        <label className="official-pyq-edit-field">
                          Shift{' '}
                          <select
                            value={String(pyqShift)}
                            onChange={(e) => setPyqShift(Number(e.target.value))}
                            disabled={busy || approveBusy}
                          >
                            <option value="1">Shift 1</option>
                            <option value="2">Shift 2</option>
                          </select>
                        </label>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy || approveBusy}
                          onClick={onSavePyqDateShift}
                        >
                          Save date &amp; shift
                        </button>
                      </div>
                    ) : null}
                    <p className="form-hint" role="status">
                      Opened <strong>{filledPreviewCount}</strong> filled question(s)
                      {previewMeta.count > filledPreviewCount
                        ? ` + ${previewMeta.count - filledPreviewCount} reserved`
                        : ''}
                      {previewExpected
                        ? ` (detected ${previewExpected} in OCR/catalog)`
                        : ''}
                      {filledPreviewCount > 0 &&
                      filledPreviewCount < expectedMinOfficialPyqCount(selected.exam, isOtherPaper(selected))
                        ? ` — Do not approve if under ${expectedMinOfficialPyqCount(selected.exam, isOtherPaper(selected))}.`
                        : ''}
                      {extractSummary ? ` · ${extractSummary}` : ''}
                    </p>
                    {selected.status === 'pending_review' || (selected.status === 'approved' && isAdminLoggedIn()) ? (
                      <div className="official-pyq-actions" data-testid="official-pyq-answer-file">
                        <p className="form-hint">
                          Answers or solutions printed under each question, or after the last question, are read
                          with the paper. If they are in a <strong>separate file</strong> (answer key or solutions
                          PDF), add it here. They go on the questions by question number. Subject-wise parts
                          (Physics / Chemistry / Maths): select up to <strong>3 files</strong> at once.
                        </p>
                        <label className="btn btn-ghost btn-sm">
                          {answerFileBusy
                            ? `Reading answer file… ${Math.round(answerFilePct)}%`
                            : 'Add answers / solutions from another file (1–3)'}
                          <input
                            type="file"
                            accept=".pdf,.doc,.docx,.txt,application/pdf,text/plain,image/*"
                            hidden
                            multiple
                            disabled={answerFileBusy || busy || approveBusy}
                            data-testid="official-pyq-answer-file-input"
                            onChange={onAnswerFile}
                          />
                        </label>
                      </div>
                    ) : null}
                    {!isOtherPaper(selected) &&
                    (selected.status === 'pending_review' || (selected.status === 'approved' && isAdminLoggedIn())) ? (
                      <div className="official-pyq-actions" data-testid="official-pyq-institute-solutions">
                        <p className="form-hint">
                          Have a <strong>solutions PDF from a coaching institute</strong> (Allen, Resonance, FIITJEE…)?
                          Same idea as PYQ upload: <strong>Mathpix first</strong> for clear drawn maths. If solutions
                          are in <strong>three subject PDFs</strong>, select all three at once (max 3). FIITJEE font-junk
                          PDF text never becomes a student solution — only answers from that layer.{' '}
                          <strong>Run quality check and fix</strong> also auto-repairs solutions from the same paper
                          PDF or a separate answer/institute PDF (local only). If solutions still look like raw
                          letters, press <strong>Re-read institute with Mathpix</strong>. Unreadable leftovers are
                          cleared so <strong>Hybrid AI</strong> fills only the remaining gap (~5–10%). The official
                          answer key always wins.
                          {selected.instituteSolutions?.institute
                            ? ` Last added: ${selected.instituteSolutions.institute}${
                                selected.instituteSolutions.fileName ? ` (“${selected.instituteSolutions.fileName}”)` : ''
                              }.`
                            : ''}
                        </p>
                        <label className="official-pyq-edit-field">
                          Institute name{' '}
                          <input
                            type="text"
                            value={instituteName}
                            placeholder={selected.instituteSolutions?.institute || 'e.g. Allen'}
                            maxLength={80}
                            disabled={instituteBusy}
                            data-testid="official-pyq-institute-name"
                            onChange={(e) => setInstituteName(e.target.value)}
                          />
                        </label>
                        <label
                          className="btn btn-ghost btn-sm"
                          aria-disabled={!(instituteName || selected.instituteSolutions?.institute || '').trim()}
                        >
                          {instituteBusy
                            ? `Reading institute solutions… ${Math.round(institutePct)}%`
                            : 'Add institute solutions (1–3 PDFs)'}
                          <input
                            type="file"
                            accept=".pdf,application/pdf"
                            hidden
                            multiple
                            disabled={
                              instituteBusy ||
                              busy ||
                              approveBusy ||
                              !(instituteName || selected.instituteSolutions?.institute || '').trim()
                            }
                            data-testid="official-pyq-institute-file-input"
                            onChange={onInstituteFile}
                          />
                        </label>
                        {selected.instituteSolutions?.pdfStored !== false &&
                        (selected.instituteSolutions?.institute || instituteName) ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={instituteBusy || busy || approveBusy || Boolean(qualityBusyId)}
                            data-testid="official-pyq-institute-mathpix-reread"
                            onClick={() => void onRereadInstituteMathpix()}
                          >
                            {instituteBusy
                              ? `Mathpix re-read… ${Math.round(institutePct)}%`
                              : 'Re-read institute with Mathpix'}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    {selected.status === 'approved' ? (
                      <div className="official-pyq-actions" data-testid="official-pyq-approved-actions">
                        <p className="form-hint" data-testid="official-pyq-fix-tags-hint">
                          Approved — students do not see this paper yet. Each question below uses the
                          Question Bank metatag fields: Subject, Unit, Chapter, Topic, Type of question,
                          Exam assigned, Toughness, and Source, plus Answer and Solution.
                          {isAdminLoggedIn()
                            ? ' Fill them by hand, or ask Hybrid AI to fill them (optional). The question wording is not changed. Then press Publish.'
                            : ' Only an admin can change them.'}
                        </p>
                        {publishGaps && publishGaps.total > 0 ? (
                          <p className="form-hint" data-testid="official-pyq-publish-gaps">
                            {publishGaps.noChapter || publishGaps.noAnswer || publishGaps.noSolution
                              ? `Still blank: ${publishGaps.noChapter} without a chapter, ${publishGaps.noAnswer} without an answer, ${publishGaps.noSolution} without a solution (of ${publishGaps.total}). ${
                                  isOtherPaper(selected) && publishGaps.noAnswer
                                    ? 'Every question needs an answer before Publish.'
                                    : 'You can still Publish.'
                                }`
                              : `All ${publishGaps.total} questions have a chapter, answer, and solution.`}
                          </p>
                        ) : null}
                        {isAdminLoggedIn() ? (
                          <OfficialPyqHybridFill
                            paperId={selected.id}
                            onChanged={() => {
                              bump()
                              setPreviewReload((n) => n + 1)
                            }}
                          />
                        ) : null}
                        {isAdminLoggedIn() && isBookPaper(selected) ? (
                          <button
                            type="button"
                            className="btn btn-primary"
                            data-testid="book-paper-publish"
                            disabled={approveBusy}
                            aria-busy={approveBusy}
                            onClick={() => void onPublish()}
                          >
                            {approveBusy ? 'Publishing…' : 'Publish to the Question Bank'}
                          </button>
                        ) : isAdminLoggedIn() && isOtherPaper(selected) ? (
                          <div className="official-pyq-publish-audience" data-testid="other-paper-publish-choice">
                            <p className="form-hint">
                              <strong>Publish — whose paper is this?</strong>
                            </p>
                            <button
                              type="button"
                              className="btn btn-primary"
                              data-testid="other-paper-publish-other-institute"
                              disabled={approveBusy}
                              aria-busy={approveBusy}
                              onClick={() => void onPublish('other_institute')}
                            >
                              {approveBusy ? 'Publishing…' : "Another institute's paper — students get its questions only"}
                            </button>{' '}
                            <button
                              type="button"
                              className="btn btn-primary"
                              data-testid="other-paper-publish-own"
                              disabled={approveBusy}
                              aria-busy={approveBusy}
                              onClick={() => void onPublish('own')}
                            >
                              {approveBusy ? 'Publishing…' : 'Our own paper — students also see the whole paper under Tests'}
                            </button>
                          </div>
                        ) : isAdminLoggedIn() ? (
                          <button
                            type="button"
                            className="btn btn-primary"
                            data-testid="official-pyq-publish"
                            disabled={approveBusy}
                            aria-busy={approveBusy}
                            onClick={() => void onPublish()}
                          >
                            {approveBusy ? 'Publishing…' : 'Publish'}
                          </button>
                        ) : null}
                        {approveBusy ? (
                          <p className="official-pyq-progress" role="status" data-testid="official-pyq-publish-progress">
                            {approvePct}% · {approveLabel}
                          </p>
                        ) : null}
                        {isAdminLoggedIn() ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            data-testid="official-pyq-send-back"
                            disabled={approveBusy}
                            onClick={() => void onSendApprovedToPending()}
                          >
                            Unapprove — send back for review
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    {selected.status === 'published' ? (
                      <div className="official-pyq-actions" data-testid="official-pyq-published-actions">
                        {isBookPaper(selected) ? (
                          <p className="form-hint" data-testid="book-paper-published">
                            Published to the Question Bank, tagged with {selected.bookName || 'the book'}
                            {selected.bookChapter ? ` · ${selected.bookChapter}` : ''}
                            {selected.bookExercise ? ` · ${selected.bookExercise}` : ''}. To change anything, press
                            Unpublish first.
                          </p>
                        ) : isOtherPaper(selected) ? (
                          <p className="form-hint" data-testid="other-paper-published-audience">
                            {selected.publishAudience === 'own'
                              ? 'Published as our own paper — its questions are in the Question Bank and students see the whole paper under Tests.'
                              : "Published as another institute's paper — its questions are in the Question Bank and served to students; the paper itself is hidden from them."}{' '}
                            To change anything, press Unpublish first.
                          </p>
                        ) : (
                        <p className="form-hint">
                          Published — students can use this paper and every question has its final
                          Question ID. To change tags, answers, or solutions, press Unpublish first.
                        </p>
                        )}
                        {isAdminLoggedIn() && !isOtherPaper(selected) ? (
                        <OfficialPyqReplicaControls
                          paper={selected}
                          onCreated={(paper, all) => {
                            const list = Array.isArray(all) && all.length ? all : [paper]
                            writeOfficialPyqUi({ filter: 'pending_review', openId: paper.id })
                            openOfficialPaper(paper)
                            setMessage(
                              list.length > 1
                                ? list.length +
                                  ' similar papers are in Pending approval (−1, Same, +1, +2). They are not published. Approve one when it looks right. Each question then gets a Child Id.'
                                : 'Similar paper is in Pending approval. It is not published. Approve it when it looks right. Each question then gets a Child Id.',
                            )
                            bump()
                          }}
                        />
                        ) : null}
                        {isAdminLoggedIn() ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          data-testid="official-pyq-unpublish"
                          onClick={() => void onUnpublishToApproved()}
                        >
                          Unpublish — back to Approved
                        </button>
                        ) : null}
                      </div>
                    ) : null}
                    {selected.status === 'rejected' ? (
                      <div className="official-pyq-actions">
                        <p className="form-hint">
                          This paper is in Rejected. It is not in student PYQ. Open it here to review.
                          Move it back to Pending only if you still want to Approve it.
                        </p>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          data-testid="official-pyq-return-pending"
                          onClick={() => void onReturnRejectedToPending()}
                        >
                          Move back to Pending approval
                        </button>
                      </div>
                    ) : null}
                    {filledPreviewCount === 0 && siblingWithQuestions ? (
                      <div className="official-pyq-missing-slots" data-testid="official-pyq-recover-sibling">
                        <p className="upload-error">
                          This is <strong>{selected.paperLabel}</strong> — it has no uploaded questions
                          and no stored OCR. Your reviewed paper is still stored as{' '}
                          <strong>{siblingWithQuestions.paperLabel}</strong> (
                          {officialPyqPaperQuestionCount(siblingWithQuestions)} questions
                          {siblingWithQuestions.status === 'approved'
                            ? ', under Approved'
                            : siblingWithQuestions.status === 'published'
                              ? ', under Published'
                              : ''}).
                          Re-parse cannot restore this empty Paper 2 row.
                        </p>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => {
                            const status = siblingWithQuestions.status
                            writeOfficialPyqUi({
                              filter:
                                status === 'approved' || status === 'published' || status === 'rejected'
                                  ? status
                                  : 'pending_review',
                              openId: siblingWithQuestions.id,
                            })
                            openOfficialPaper(siblingWithQuestions)
                            bump()
                          }}
                        >
                          Open the stored {officialPyqPaperQuestionCount(siblingWithQuestions)}-question paper
                        </button>
                      </div>
                    ) : null}
                    {selected.status === 'pending_review' &&
                    missingSlots.length > 0 &&
                    filledPreviewCount > 0 ? (
                      <div className="official-pyq-missing-slots">
                        <p className="upload-error">
                          Short count: {filledPreviewCount} filled vs {previewExpected} detected.
                          Missing Q{missingSlots.join(', Q')}.
                        </p>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          data-testid="official-pyq-reserve-missing"
                          onPointerDown={(e) => {
                            if (e.button != null && e.button !== 0) return
                            e.preventDefault()
                            e.stopPropagation()
                            onReserveMissingSlots()
                          }}
                          onClick={(e) => {
                            if (e.detail > 0) return
                            e.preventDefault()
                            e.stopPropagation()
                            onReserveMissingSlots()
                          }}
                        >
                          Add missing questions later
                        </button>
                      </div>
                    ) : null}
                    {extractionReport ? (
                      <Suspense fallback={<p className="form-hint">Loading extraction summary…</p>}>
                        <ExtractionSummaryTable report={extractionReport} compact />
                      </Suspense>
                    ) : null}
                    {!selected.aiReplicaPaper && (selected.status === 'pending_review' || selected.factsConfirmedAt) ? (
                      <ErrorBoundary compact title="Paper facts hit an error">
                        <Suspense fallback={null}>
                          <OfficialPyqPaperFactsForm
                            key={selected.id}
                            paperId={selected.id}
                            onChanged={() => {
                              bump()
                              setPreviewReload((n) => n + 1)
                              setCardEditTick((n) => n + 1)
                              setOpenedPaper((prev) =>
                                prev?.id === selected.id ? lookupSavedPaperSummary(selected.id) || prev : prev,
                              )
                            }}
                          />
                        </Suspense>
                      </ErrorBoundary>
                    ) : null}
                    {selected.status === 'pending_review' && (
                      <div className="official-pyq-actions bank-review-status-actions">
                        <label className="btn btn-ghost btn-sm">
                          Attach JSON/CSV questions
                          <input
                            type="file"
                            accept=".json,.csv"
                            hidden
                            disabled={reParseBusy}
                            onChange={(e) => {
                              const f = e.target.files?.[0]
                              e.target.value = ''
                              if (f) attachQuestionsToSelected(f)
                            }}
                          />
                        </label>
                        {canReExtractStoredText && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            data-testid="official-pyq-reparse-stored"
                            disabled={reParseBusy || healPdfBusy}
                            aria-busy={reParseBusy}
                            onPointerDown={(e) => {
                              if (e.button != null && e.button !== 0) return
                              e.preventDefault()
                              e.stopPropagation()
                              if (!reParseBusy && !healPdfBusy) void onReExtractStoredText()
                            }}
                            onClick={(e) => {
                              if (e.detail > 0) return
                              e.preventDefault()
                              e.stopPropagation()
                              if (!reParseBusy && !healPdfBusy) void onReExtractStoredText()
                            }}
                          >
                            {reParseBusy ? 'Re-parsing…' : 'Re-parse stored OCR'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          data-testid="official-pyq-fix-from-saved-pdf"
                          disabled={reParseBusy || healPdfBusy}
                          aria-busy={healPdfBusy}
                          title="Mathpix reads the PDF already stored for Compare, then fills only empty stems / missing figures. Does not invent text."
                          onPointerDown={(e) => {
                            if (e.button != null && e.button !== 0) return
                            e.preventDefault()
                            e.stopPropagation()
                            if (!reParseBusy && !healPdfBusy) void onHealGapsFromSavedPdf()
                          }}
                          onClick={(e) => {
                            if (e.detail > 0) return
                            e.preventDefault()
                            e.stopPropagation()
                            if (!reParseBusy && !healPdfBusy) void onHealGapsFromSavedPdf()
                          }}
                        >
                          {healPdfBusy ? 'Fixing from saved PDF…' : 'Fix gaps from saved PDF'}
                        </button>
                        <p className="form-hint" data-testid="official-pyq-reparse-vs-saved-pdf">
                          <strong>Re-parse stored OCR</strong> only re-splits the Mathpix text already saved —
                          it cannot invent Physics pages Mathpix never saw.{' '}
                          <strong>Fix gaps from saved PDF</strong> Mathpix-reads the PDF stored for Compare and
                          fills only empty stems / missing figures that that PDF actually yields. It also runs
                          on its own after upload / quality when those gaps exist and a PDF is on file (skips
                          when there is nothing to fill, or the same gaps were already tried).
                        </p>
                        <p className="form-hint" data-testid="official-pyq-fill-after-approve">
                          Tags, answers, and solutions are not filled yet. After you approve, open the
                          paper under Approved and fill them by hand or press Fill tags, answers &amp;
                          solutions (Hybrid AI). Then press Publish. Answers printed on the paper are
                          already here.
                        </p>
                        <ErrorBoundary compact title="Compare with original paper hit an error">
                          <Suspense fallback={null}>
                            <OfficialPyqOriginalComparePanel
                              paperId={selected.id}
                              flaggedGoTo={
                                selected.localQuality?.revision === LOCAL_QUALITY_REVISION &&
                                Array.isArray(selected.localQuality?.failedGoTo)
                                  ? selected.localQuality.failedGoTo
                                  : []
                              }
                              onChanged={() => {
                                bump()
                                setCardEditTick((n) => n + 1)
                                setOpenedPaper((prev) =>
                                  prev?.id === selected.id ? lookupSavedPaperSummary(selected.id) || prev : prev,
                                )
                              }}
                            />
                          </Suspense>
                        </ErrorBoundary>
                        {reParseBusy ||
                        healPdfBusy ||
                        (progressLabel && isReParseProgressLabel(progressLabel)) ? (
                          <p className="official-pyq-progress official-pyq-reparse-progress" role="status">
                            {progressLabel ||
                              (healPdfBusy ? 'Fixing gaps from saved PDF…' : 'Re-parsing stored OCR…')}{' '}
                            {progressPct > 0 ? `${Math.round(progressPct)}%` : ''}
                          </p>
                        ) : null}
                        {approveBusy ? (
                          <p
                            className="official-pyq-progress official-pyq-approve-progress"
                            data-testid="official-pyq-approve-progress"
                            role="status"
                          >
                            {approveLabel || 'Approving…'}{' '}
                            {approvePct > 0 ? `${Math.round(approvePct)}%` : ''}
                          </p>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn-primary"
                          data-testid="official-pyq-approve"
                          disabled={approveBlockers.length > 0 || approveBusy}
                          aria-busy={approveBusy}
                          onPointerDown={(e) => {
                            if (e.button != null && e.button !== 0) return
                            e.preventDefault()
                            e.stopPropagation()
                            if (approveBlockers.length === 0 && !approveBusy) void onApprove()
                          }}
                          onClick={(e) => {
                            if (e.detail > 0) return
                            e.preventDefault()
                            e.stopPropagation()
                            if (approveBlockers.length === 0 && !approveBusy) void onApprove()
                          }}
                        >
                          {approveBusy ? 'Approving…' : 'Reviewed — Approve'}
                        </button>
                        <input
                          type="text"
                          className="official-pyq-reject-reason"
                          placeholder="Reject reason (optional)"
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                        />
                        <button type="button" className="btn btn-ghost" onClick={onReject}>
                          Reject
                        </button>
                      </div>
                    )}
                    {selected.status === 'pending_review' && (approveBlockers.length > 0 || error) ? (
                      <p className="upload-error" data-testid="official-pyq-approve-error">
                        {approveBlockers.length ? approveBlockers.join(' ') : error}
                      </p>
                    ) : null}
                    <ErrorBoundary compact title="Preview hit an error">
                      <OfficialPyqPreviewPager
                        paperId={selectedId}
                        reloadToken={`${previewReload}:${selected?.status ?? ''}`}
                        onMeta={onPreviewMeta}
                      />
                    </ErrorBoundary>
                </>
              ) : (
                <p className="form-hint" role="status">
                  Loading paper…
                </p>
              )}
            </div>
        </section>
      ) : null}
    </div>
  )
}
