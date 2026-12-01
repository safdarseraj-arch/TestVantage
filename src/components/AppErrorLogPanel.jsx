import { useCallback, useEffect, useState } from 'react'
import {
  APP_ERROR_LOG_EVENT,
  countOpenAppErrors,
  exportAppErrorLogJson,
  formatAppErrorWhen,
  labelAppErrorSource,
  labelAppErrorStatus,
  listAppErrors,
  listAppErrorsSync,
  updateAppErrorStatus,
} from '../utils/appErrorLog.js'

/**
 * Staff-facing durable error log (quality, compare, reports, runtime, upload).
 * @param {{ open: boolean, onClose: () => void }} props
 */
export default function AppErrorLogPanel({ open, onClose }) {
  const [statusFilter, setStatusFilter] = useState('open')
  const [entries, setEntries] = useState(() => listAppErrorsSync({ status: 'open', limit: 120 }))
  const [busyId, setBusyId] = useState('')
  const [noteDraft, setNoteDraft] = useState(/** @type {Record<string, string>} */ ({}))
  const [exportMsg, setExportMsg] = useState('')

  const refresh = useCallback(async () => {
    const filter = statusFilter === 'all' ? {} : { status: statusFilter }
    const list = await listAppErrors({ ...filter, limit: 120 })
    setEntries(list)
  }, [statusFilter])

  useEffect(() => {
    if (!open) return undefined
    setEntries(listAppErrorsSync(statusFilter === 'all' ? { limit: 120 } : { status: statusFilter, limit: 120 }))
    void refresh()
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    const onChange = () => {
      void refresh()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener(APP_ERROR_LOG_EVENT, onChange)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener(APP_ERROR_LOG_EVENT, onChange)
    }
  }, [open, onClose, refresh, statusFilter])

  if (!open) return null

  const openCount = countOpenAppErrors()

  const markFixed = async (id) => {
    setBusyId(id)
    try {
      await updateAppErrorStatus(id, 'fixed', noteDraft[id] || 'Marked fixed in Error log')
      setNoteDraft((d) => {
        const next = { ...d }
        delete next[id]
        return next
      })
      await refresh()
    } finally {
      setBusyId('')
    }
  }

  const onExport = async () => {
    try {
      const json = await exportAppErrorLogJson()
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `testvantage-error-log-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      setExportMsg('Downloaded the full error log.')
    } catch {
      setExportMsg('Could not download the log.')
    }
  }

  return (
    <div
      className="upload-history-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-error-log-title"
      onClick={(e) => e.target === e.currentTarget && onClose()}
      data-testid="app-error-log-panel"
    >
      <div className="upload-history-panel card app-error-log-panel">
        <div className="upload-history-head">
          <div>
            <h3 id="app-error-log-title">Error log</h3>
            <p className="form-hint">
              Problems found by quality check, Compare, upload, or people who report a question — kept on this
              browser. {openCount ? `${openCount} still open.` : 'Nothing open right now.'}
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="app-error-log-filters">
          <label>
            Show{' '}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              data-testid="app-error-log-status-filter"
            >
              <option value="open">Still open</option>
              <option value="fixed">Fixed</option>
              <option value="auto_fixed">Auto-fixed</option>
              <option value="wont_fix">Won’t fix</option>
              <option value="all">All</option>
            </select>
          </label>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refresh()}>
            Refresh
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void onExport()}>
            Download JSON
          </button>
        </div>
        {exportMsg ? <p className="form-hint">{exportMsg}</p> : null}

        {entries.length === 0 ? (
          <p className="form-hint upload-history-empty">
            No errors in this filter yet. When quality check or Compare finds a problem, it shows up here.
          </p>
        ) : (
          <ol className="upload-history-timeline app-error-log-list">
            {entries.map((entry) => {
              const tone =
                entry.status === 'fixed' || entry.status === 'auto_fixed'
                  ? 'ok'
                  : entry.status === 'wont_fix'
                    ? 'warn'
                    : 'bad'
              return (
                <li key={entry.id} className={`upload-history-item upload-history-item--${tone}`}>
                  <div className="upload-history-item-head">
                    <time dateTime={entry.lastSeenAt || entry.at}>
                      {formatAppErrorWhen(entry.lastSeenAt || entry.at)}
                    </time>
                    <span className="upload-history-mode">{labelAppErrorSource(entry)}</span>
                    <span
                      className={`upload-history-badge upload-history-badge--${
                        tone === 'ok' ? 'ok' : tone === 'warn' ? 'warn' : 'bad'
                      }`}
                    >
                      {labelAppErrorStatus(entry)}
                    </span>
                    {(entry.count || 1) > 1 ? (
                      <span className="form-hint">×{entry.count}</span>
                    ) : null}
                  </div>
                  <div className="upload-history-file">{entry.message}</div>
                  {entry.goTo || entry.paperId || entry.questionId ? (
                    <div className="upload-history-meta">
                      {entry.goTo ? <span>Q {entry.goTo}</span> : null}
                      {entry.paperId ? <span>Paper {entry.paperId}</span> : null}
                      {entry.questionId ? <span>ID {entry.questionId}</span> : null}
                    </div>
                  ) : null}
                  {entry.suggestedFix ? (
                    <p className="upload-history-preview">
                      Suggested fix{entry.knownErrorId ? ` (${entry.knownErrorId})` : ''}: {entry.suggestedFix}
                    </p>
                  ) : null}
                  {entry.fixNote ? <p className="form-hint">Note: {entry.fixNote}</p> : null}
                  {entry.detail ? <p className="upload-history-error">{entry.detail}</p> : null}
                  {entry.status === 'open' ? (
                    <div className="app-error-log-fix-row">
                      <input
                        type="text"
                        className="app-error-log-note"
                        placeholder="Short note (what fixed it)"
                        value={noteDraft[entry.id] || ''}
                        onChange={(e) =>
                          setNoteDraft((d) => ({ ...d, [entry.id]: e.target.value.slice(0, 200) }))
                        }
                        aria-label="Fix note"
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busyId === entry.id}
                        onClick={() => void markFixed(entry.id)}
                      >
                        Mark fixed
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={busyId === entry.id}
                        onClick={() =>
                          void updateAppErrorStatus(entry.id, 'wont_fix', noteDraft[entry.id] || '').then(
                            () => refresh(),
                          )
                        }
                      >
                        Won’t fix
                      </button>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ol>
        )}

        <div className="upload-history-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
