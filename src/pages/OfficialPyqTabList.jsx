/**
 * Official PYQ tab + paper rows. Owns filter so a tab click does not
 * re-render import tools, KaTeX preview, or extraction.
 */

import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { getOfficialPyqExamLabel } from '../data/officialPyqSources'
import { localQualityListMark } from '../utils/officialPyqLocalQuality.js'
import { getOfficialPyqUploadRepair } from '../utils/officialPyqUploadRepair.js'
import {
  countOfficialPyqPendingByStatus,
  listOfficialPyqPendingSummaries,
  officialPyqPaperQuestionCount,
} from '../utils/officialPyqPendingStore'

const TABS = [
  ['pending_review', 'Pending approval'],
  ['approved', 'Approved'],
  ['published', 'Published'],
  ['rejected', 'Rejected'],
  ['all', 'All'],
]

const UI_KEY = 'testvantage-official-pyq-ui'

const VALID_FILTERS = new Set(TABS.map(([id]) => id))

function readUi(key = UI_KEY) {
  try {
    const raw = sessionStorage.getItem(key)
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

function writeUi(patch, key = UI_KEY) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...readUi(key), ...patch }))
  } catch {
    /* ignore */
  }
}

function statusLabel(status) {
  if (status === 'pending_review') return 'Pending approval'
  if (status === 'approved') return 'Approved'
  if (status === 'published') return 'Published'
  if (status === 'rejected') return 'Rejected'
  return String(status || 'Unknown')
}

function rowKey(paper) {
  return String(paper?.id || paper?.paperId || paper?.paperLabel || '').trim()
}

/** JEE Main has one sitting per date/shift — never show Advanced-style Paper 1 / Paper 2. */
function isJeeMainPaperNumberSession(session) {
  return /^paper\s*[- ]?\d+$/i.test(String(session || '').trim())
}

/** Session text for list badges / titles (skip Paper N on JEE Main). */
export function officialPyqDisplaySession(paper) {
  const session = String(paper?.session || '').trim().replace(/\s+/g, ' ')
  if (!session) return ''
  if (String(paper?.exam || '').toLowerCase() === 'jee-main' && isJeeMainPaperNumberSession(session)) {
    return ''
  }
  return session
}

/** Show Paper 1 / Paper 2 for Advanced even when paperLabel is only "JEE Advanced 2024". */
export function paperListTitle(paper) {
  let label = String(paper?.paperLabel || '').trim() || 'Paper'
  if (String(paper?.exam || '').toLowerCase() === 'jee-main') {
    label = label.replace(/\s*[·•|\-–—]?\s*Paper\s*[- ]?\d+\b/gi, '').replace(/\s{2,}/g, ' ').trim() || label
  }
  const session = officialPyqDisplaySession(paper)
  if (!session) return label
  if (new RegExp(session.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*'), 'i').test(label)) {
    return label
  }
  return `${label} · ${session}`
}

function OfficialPyqTabList({
  kind = 'official',
  uiKey = UI_KEY,
  selectedId = null,
  listTick = 0,
  onOpen,
  onDelete,
  onQualityFix,
  qualityBusyId = '',
}) {
  const [filter, setFilter] = useState(() => {
    const saved = readUi(uiKey).filter
    return VALID_FILTERS.has(saved)
      ? saved
      : 'pending_review'
  })

  useEffect(() => {
    const saved = readUi(uiKey).filter
    if (VALID_FILTERS.has(saved)) {
      setFilter((cur) => (cur === saved ? cur : saved))
    }
  }, [listTick, uiKey])

  const papers = useMemo(() => {
    void listTick
    try {
      return listOfficialPyqPendingSummaries(filter === 'all' ? 'all' : filter, kind)
    } catch {
      return []
    }
  }, [filter, listTick, kind])

  const tabCounts = useMemo(() => {
    void listTick
    try {
      return countOfficialPyqPendingByStatus(kind)
    } catch {
      return {}
    }
  }, [listTick, kind])

  const changeFilter = useCallback((next) => {
    if (next === filter) return
    setFilter(next)
    writeUi({ filter: next }, uiKey)
  }, [filter, uiKey])

  return (
    <>
      <div className="bank-tabs official-pyq-list-tabs" role="tablist" aria-label="Paper lists">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={filter === id}
            data-testid={`official-pyq-tab-${id}`}
            className={`bank-tab${filter === id ? ' active' : ''}`}
            onPointerDown={(e) => {
              if (e.button != null && e.button !== 0) return
              e.preventDefault()
              e.stopPropagation()
              changeFilter(id)
            }}
            onClick={(e) => {
              if (e.detail > 0) return
              e.preventDefault()
              e.stopPropagation()
              changeFilter(id)
            }}
          >
            {label}
            {tabCounts[id] != null ? ` (${tabCounts[id]})` : ''}
          </button>
        ))}
      </div>

      {papers.length === 0 ? (
        <p className="form-hint">
          {filter === 'pending_review' &&
          (Number(tabCounts.approved) > 0 || Number(tabCounts.published) > 0 || Number(tabCounts.rejected) > 0)
            ? 'No papers waiting here. Click Approved, Published, or Rejected above — your papers moved there.'
            : 'No papers in this list yet.'}
        </p>
      ) : (
        <ul className="official-pyq-paper-list">
          {papers.map((p) => {
            const paperKey = rowKey(p)
            const isRowSelected = selectedId != null && paperKey === String(selectedId)
            const sessionShown = officialPyqDisplaySession(p)
            return (
              <li
                key={paperKey}
                className={`official-pyq-paper-item${isRowSelected ? ' is-selected' : ''}`}
              >
                <div className="official-pyq-paper-row">
                  <button
                    type="button"
                    className="official-pyq-paper-open"
                    data-testid="official-pyq-open-row"
                    aria-expanded={isRowSelected}
                    onPointerDown={(e) => {
                      if (e.button != null && e.button !== 0) return
                      e.preventDefault()
                      e.stopPropagation()
                      onOpen(p)
                    }}
                    onClick={(e) => {
                      if (e.detail > 0) return
                      e.preventDefault()
                      e.stopPropagation()
                      onOpen(p)
                    }}
                  >
                    <span className="official-pyq-paper-pick">{paperListTitle(p)}</span>
                    <span className="bank-review-badge">
                      {statusLabel(p.status)} · {officialPyqPaperQuestionCount(p)} Q ·{' '}
                      {getOfficialPyqExamLabel(p.exam)} {p.year}
                      {sessionShown ? ` · ${sessionShown}` : ''}
                    </span>
                    <span className="cc-sub official-pyq-paper-source">{p.sourceLabel}</span>
                    {localQualityListMark(p.localQuality) ? (
                      <span className="cc-sub" data-testid="official-pyq-local-quality">
                        {localQualityListMark(p.localQuality)}
                      </span>
                    ) : p.status === 'pending_review' ? (
                      <span className="cc-sub" data-testid="official-pyq-local-quality">
                        Quality check by local AI is running
                      </span>
                    ) : null}
                    {p.status === 'pending_review' && getOfficialPyqUploadRepair(p.id)?.label ? (
                      <span className="cc-sub" data-testid="official-pyq-upload-repair">
                        {getOfficialPyqUploadRepair(p.id).label}
                      </span>
                    ) : null}
                    <span className="official-pyq-open-label">Open preview</span>
                  </button>
                  {p.status === 'pending_review' || p.status === 'rejected' || p.status === 'approved' ? (
                    <div className="official-pyq-row-actions">
                      {(p.status === 'pending_review' || p.status === 'approved') && onQualityFix ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          data-testid="official-pyq-quality-rerun"
                          disabled={qualityBusyId === paperKey}
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            onQualityFix(p)
                          }}
                        >
                          {qualityBusyId === paperKey ? 'Checking…' : 'Run quality check and fix (Q + solutions)'}
                        </button>
                      ) : null}
                      {onDelete ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm official-pyq-row-remove"
                          onClick={() => onDelete(p)}
                        >
                          {p.status === 'rejected' ? 'Delete permanently' : 'Remove from list'}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

export default memo(OfficialPyqTabList)
