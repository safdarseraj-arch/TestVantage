import { useCallback, useEffect, useState } from 'react'
import {
  APP_ERROR_LOG_EVENT,
  buildPlatformErrorHealth,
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
 * Platform Error log — cause health for product perfection, not per-question firefighting.
 * @param {{ open: boolean, onClose: () => void }} props
 */
export default function AppErrorLogPanel({ open, onClose }) {
  const [view, setView] = useState(/** @type {'platform'|'samples'} */ ('platform'))
  const [statusFilter, setStatusFilter] = useState('open')
  const [causeFilter, setCauseFilter] = useState('')
  const [health, setHealth] = useState(() => buildPlatformErrorHealth(listAppErrorsSync({ limit: 500 })))
  const [entries, setEntries] = useState(() => listAppErrorsSync({ status: 'open', limit: 80 }))
  const [busyId, setBusyId] = useState('')
  const [noteDraft, setNoteDraft] = useState(/** @type {Record<string, string>} */ ({}))
  const [exportMsg, setExportMsg] = useState('')

  const refresh = useCallback(async () => {
    const all = await listAppErrors({ limit: 500 })
    setHealth(buildPlatformErrorHealth(all))
    if (view !== 'samples') return
    const filter = statusFilter === 'all' ? {} : { status: statusFilter }
    const list = await listAppErrors({ ...filter, limit: 120 })
    const filtered = causeFilter
      ? list.filter(
          (e) =>
            e.knownErrorId === causeFilter ||
            normalizeLoose(e.cause).includes(normalizeLoose(causeFilter)) ||
            normalizeLoose(e.message).includes(normalizeLoose(causeFilter)),
        )
      : list
    setEntries(filtered)
  }, [view, statusFilter, causeFilter])

  useEffect(() => {
    if (!open) return undefined
    setHealth(buildPlatformErrorHealth(listAppErrorsSync({ limit: 500 })))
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
  }, [open, onClose, refresh])

  if (!open) return null

  const openCount = countOpenAppErrors()
  const stats = health.stats || {}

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
      const all = await listAppErrors({ limit: 500 })
      const rollup = buildPlatformErrorHealth(all)
      const blob = new Blob(
        [
          JSON.stringify(
            {
              exportedAt: new Date().toISOString(),
              purpose: 'Platform cause health — use backlog to improve pipeline, not one card',
              stats: rollup.stats,
              backlog: rollup.backlog,
              manualGaps: rollup.manualGaps,
              covered: rollup.covered,
              rawEntries: all,
            },
            null,
            2,
          ),
        ],
        { type: 'application/json' },
      )
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `testvantage-platform-error-health-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      setExportMsg('Downloaded platform cause health (backlog + coverage).')
    } catch {
      try {
        const json = await exportAppErrorLogJson()
        const blob = new Blob([json], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `testvantage-error-log-${new Date().toISOString().slice(0, 10)}.json`
        a.click()
        URL.revokeObjectURL(url)
        setExportMsg('Downloaded raw error log.')
      } catch {
        setExportMsg('Could not download the log.')
      }
    }
  }

  const openCauseSamples = (knownErrorId, preferStatus) => {
    setCauseFilter(knownErrorId)
    setStatusFilter(preferStatus || 'all')
    setView('samples')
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
            <h3 id="app-error-log-title">Platform error health</h3>
            <p className="form-hint">
              Use this to perfect the product pipeline (OCR → quality → Compare), not to chase one question.
              Fix a <em>cause</em> once so glued words, glued options, lost figures, etc. stop appearing.{' '}
              {openCount ? `${openCount} open samples.` : 'No open samples.'}
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="app-error-log-filters" role="tablist" aria-label="Error log view">
          <button
            type="button"
            className={`btn btn-sm ${view === 'platform' ? 'btn-primary' : 'btn-ghost'}`}
            data-testid="app-error-view-platform"
            onClick={() => setView('platform')}
          >
            Cause backlog
          </button>
          <button
            type="button"
            className={`btn btn-sm ${view === 'samples' ? 'btn-primary' : 'btn-ghost'}`}
            data-testid="app-error-view-samples"
            onClick={() => {
              setView('samples')
              void refresh()
            }}
          >
            Sample cases
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refresh()}>
            Refresh
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void onExport()}>
            Download health JSON
          </button>
        </div>
        {exportMsg ? <p className="form-hint">{exportMsg}</p> : null}

        {view === 'platform' ? (
          <>
            <div className="app-error-health-stats" data-testid="app-error-health-stats">
              <span>
                <strong>{stats.openCauseTypes || 0}</strong> cause types open
              </span>
              <span>
                <strong>{stats.pipelineGaps || 0}</strong> need pipeline work
              </span>
              <span>
                <strong>{stats.recurring || 0}</strong> keep coming back
              </span>
              <span>
                <strong>{stats.autoCovered || 0}</strong> covered by auto-repair
              </span>
            </div>

            <section className="app-error-cause-board" data-testid="app-error-cause-board" aria-label="Platform backlog">
              <div className="app-error-cause-board-head">
                <strong>Priority backlog (fix the platform)</strong>
                <span className="form-hint">
                  Ranked by open volume, papers hit, and recurrence — not by a single Q number
                </span>
              </div>
              {(health.backlog || []).length === 0 ? (
                <p className="form-hint upload-history-empty">
                  No active platform gaps in the log. Auto-covered causes are listed below — keep quality check
                  running on new uploads.
                </p>
              ) : (
                <ul className="app-error-cause-list">
                  {health.backlog.map((row, index) => (
                    <li
                      key={row.knownErrorId}
                      className={`app-error-cause-item app-error-cause-item--${healthTone(row.health)}`}
                    >
                      <button
                        type="button"
                        className="app-error-cause-pick"
                        data-testid={`app-error-cause-${row.knownErrorId}`}
                        onClick={() => openCauseSamples(row.knownErrorId, row.open > 0 ? 'open' : 'all')}
                      >
                        <span className="app-error-cause-title">
                          #{index + 1} {row.title}
                        </span>
                        <span
                          className={`upload-history-badge upload-history-badge--${
                            healthTone(row.health) === 'ok' ? 'ok' : healthTone(row.health) === 'warn' ? 'warn' : 'bad'
                          }`}
                        >
                          {row.statusLabel}
                        </span>
                      </button>
                      <p className="form-hint">Cause: {row.cause}</p>
                      <p className="upload-history-preview" data-testid="app-error-platform-action">
                        Platform action: {row.platformAction}
                      </p>
                      <p className="form-hint">
                        Seen {row.total}
                        {row.papersHit ? ` · ${row.papersHit} paper(s)` : ''}
                        {row.recurred ? ` · recurred ${row.recurred}` : ''}
                        {row.autoRepairable ? ' · has auto-repair' : ' · no auto-repair yet'}
                        {row.lastSeenAt ? ` · last ${formatAppErrorWhen(row.lastSeenAt)}` : ''}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {(health.manualGaps || []).length > 0 ? (
              <section className="app-error-cause-board app-error-cause-board--secondary" aria-label="Manual gaps">
                <div className="app-error-cause-board-head">
                  <strong>Still need a product rule</strong>
                  <span className="form-hint">Hand-fixed before — add auto-repair / parse coverage</span>
                </div>
                <ul className="app-error-cause-list">
                  {health.manualGaps.map((row) => (
                    <li key={`gap-${row.knownErrorId}`} className="app-error-cause-item app-error-cause-item--warn">
                      <button
                        type="button"
                        className="app-error-cause-pick"
                        onClick={() => openCauseSamples(row.knownErrorId, 'all')}
                      >
                        <span className="app-error-cause-title">{row.title}</span>
                        <span className="upload-history-badge upload-history-badge--warn">{row.statusLabel}</span>
                      </button>
                      <p className="form-hint">Platform action: {row.platformAction}</p>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <section className="app-error-cause-board app-error-cause-board--secondary" aria-label="Covered causes">
              <div className="app-error-cause-board-head">
                <strong>Covered / under control</strong>
                <span className="form-hint">These should not need per-question work</span>
              </div>
              {(health.covered || []).length === 0 ? (
                <p className="form-hint">No covered causes yet.</p>
              ) : (
                <ul className="app-error-cause-list app-error-cause-list--compact">
                  {health.covered.map((row) => (
                    <li key={`ok-${row.knownErrorId}`} className="app-error-cause-item app-error-cause-item--ok">
                      <button
                        type="button"
                        className="app-error-cause-pick"
                        onClick={() => openCauseSamples(row.knownErrorId, 'auto_fixed')}
                      >
                        <span className="app-error-cause-title">{row.title}</span>
                        <span className="upload-history-badge upload-history-badge--ok">{row.statusLabel}</span>
                      </button>
                      <p className="form-hint">
                        {row.autoRepairable ? 'Future: auto-repair on quality check' : row.prevention}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : (
          <>
            <p className="form-hint">
              Sample cases for evidence only. Prefer fixing the cause in the backlog so new papers stay clean.
              {causeFilter ? ` Filtered: ${causeFilter}.` : ''}
            </p>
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
              {causeFilter ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setCauseFilter('')}
                  data-testid="app-error-clear-cause-filter"
                >
                  Clear cause filter
                </button>
              ) : null}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setView('platform')}>
                Back to backlog
              </button>
            </div>

            {entries.length === 0 ? (
              <p className="form-hint upload-history-empty">No sample cases in this filter.</p>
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
                        {(entry.count || 1) > 1 ? <span className="form-hint">×{entry.count}</span> : null}
                      </div>
                      <div className="upload-history-file">{entry.message}</div>
                      {entry.goTo || entry.paperId || entry.knownErrorId ? (
                        <div className="upload-history-meta">
                          {entry.goTo ? <span>Q {entry.goTo} (sample)</span> : null}
                          {entry.paperId ? <span>Paper {entry.paperId}</span> : null}
                          {entry.knownErrorId ? <span>{entry.knownErrorId}</span> : null}
                        </div>
                      ) : null}
                      {entry.cause ? (
                        <p className="upload-history-preview" data-testid="app-error-cause">
                          Cause: {entry.cause}
                        </p>
                      ) : null}
                      {entry.prevention ? (
                        <p className="form-hint" data-testid="app-error-prevention">
                          Prevention: {entry.prevention}
                        </p>
                      ) : null}
                      <p className="form-hint" data-testid="app-error-repair-status">
                        Repair status: {labelAppErrorStatus(entry)}
                        {entry.fixNote ? ` — ${entry.fixNote}` : ''}
                      </p>
                      {entry.status === 'open' ? (
                        <div className="app-error-log-fix-row">
                          <input
                            type="text"
                            className="app-error-log-note"
                            placeholder="Optional note (prefer pipeline fix)"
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
                            Mark sample fixed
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
          </>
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

/** @param {string} [health] */
function healthTone(health) {
  if (health === 'auto_covered' || health === 'healthy') return 'ok'
  if (health === 'manual_gap' || health === 'watch') return 'warn'
  return 'bad'
}

/** @param {string} [text] */
function normalizeLoose(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/-/g, ' ')
}
