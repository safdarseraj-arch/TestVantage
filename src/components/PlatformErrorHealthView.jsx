import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  APP_ERROR_LOG_EVENT,
  buildPlatformErrorHealth,
  formatAppErrorWhen,
  labelAppErrorSource,
  labelAppErrorStatus,
  listAppErrors,
  listAppErrorsSync,
  resolveAppErrorsByCause,
  trainLocalAiFromAppErrorLog,
  updateAppErrorStatus,
} from '../utils/appErrorLog.js'
import { LOCAL_AI_LEARNING_EVENT } from '../utils/localAiErrorLearning.js'
import PipelineErrorImprovementView from './PipelineErrorImprovementView.jsx'
import { classifyPipelineError, pipelineCategory } from '../utils/officialPyqPipelineErrors.js'

/**
 * Platform cause health body (page or modal). Perfect the pipeline, not one Q.
 * @param {{
 *   onRequestSamples?: (knownErrorId: string, status?: string) => void
 *   initialView?: 'platform'|'samples'
 *   initialCauseFilter?: string
 * }} [props]
 */
export default function PlatformErrorHealthView({
  onRequestSamples,
  initialView = 'pipeline',
  initialCauseFilter = '',
} = {}) {
  const [view, setView] = useState(/** @type {'pipeline'|'platform'|'samples'} */ (initialView))
  const [statusFilter, setStatusFilter] = useState('open')
  const [causeFilter, setCauseFilter] = useState(initialCauseFilter)
  const [causeQuery, setCauseQuery] = useState('')
  const [health, setHealth] = useState(() => buildPlatformErrorHealth(listAppErrorsSync({ limit: 500 })))
  const [entries, setEntries] = useState(() => listAppErrorsSync({ status: 'open', limit: 80 }))
  const [busyId, setBusyId] = useState('')
  const [busyCause, setBusyCause] = useState('')
  const [noteDraft, setNoteDraft] = useState(/** @type {Record<string, string>} */ ({}))
  const [exportMsg, setExportMsg] = useState('')
  const [flash, setFlash] = useState('')

  const refresh = useCallback(async () => {
    const all = await listAppErrors({ limit: 500 })
    setHealth(buildPlatformErrorHealth(all))
    if (view !== 'samples') return
    const filter = statusFilter === 'all' ? {} : { status: statusFilter }
    const list = (await listAppErrors({ ...filter, limit: 500 })).filter((e) => !e.pipeline?.record)
    const filtered = (causeFilter
      ? list.filter(
          (e) =>
            e.knownErrorId === causeFilter ||
            normalizeLoose(e.cause).includes(normalizeLoose(causeFilter)) ||
            normalizeLoose(e.message).includes(normalizeLoose(causeFilter)),
        )
      : list).slice(0, 120)
    setEntries(filtered)
  }, [view, statusFilter, causeFilter])

  useEffect(() => {
    setHealth(buildPlatformErrorHealth(listAppErrorsSync({ limit: 500 })))
    void refresh()
    const onChange = () => {
      void refresh()
    }
    window.addEventListener(APP_ERROR_LOG_EVENT, onChange)
    window.addEventListener(LOCAL_AI_LEARNING_EVENT, onChange)
    return () => {
      window.removeEventListener(APP_ERROR_LOG_EVENT, onChange)
      window.removeEventListener(LOCAL_AI_LEARNING_EVENT, onChange)
    }
  }, [refresh])

  const stats = health.stats || {}
  const nextFocus = health.nextFocus
  const learning = health.learning || {}

  const trainNow = () => {
    void trainLocalAiFromAppErrorLog()
      .then((result) => {
        setFlash(
          `Local AI trained from uploads + Error log + quality/compare/solutions: ${result.reinforced} reinforced · ${result.lessons} lessons` +
            (result.fromUploads || result.fromPapers
              ? ` (log ${result.fromErrorLog || 0}, uploads ${result.fromUploads || 0}, papers ${result.fromPapers || 0})`
              : '') +
            '.',
        )
        void refresh()
      })
      .catch(() => {
        setFlash('Could not train Local AI from platform history.')
      })
  }

  const filteredBacklog = useMemo(() => {
    const q = normalizeLoose(causeQuery)
    const rows = health.backlog || []
    if (!q) return rows
    return rows.filter(
      (r) =>
        normalizeLoose(r.title).includes(q) ||
        normalizeLoose(r.cause).includes(q) ||
        normalizeLoose(r.knownErrorId).includes(q) ||
        normalizeLoose(r.platformAction).includes(q),
    )
  }, [health.backlog, causeQuery])

  const openCauseSamples = (knownErrorId, preferStatus) => {
    setCauseFilter(knownErrorId)
    setStatusFilter(preferStatus || 'all')
    setView('samples')
    onRequestSamples?.(knownErrorId, preferStatus)
  }

  const markCausePipelineFixed = async (row) => {
    setBusyCause(row.knownErrorId)
    try {
      const n = resolveAppErrorsByCause(row.knownErrorId, {
        status: 'fixed',
        fixNote: `Pipeline fix for ${row.title}: ${row.platformAction}`.slice(0, 400),
      })
      setFlash(
        n
          ? `Closed ${n} open sample(s) for “${row.title}”. Keep the pipeline rule so it does not return.`
          : `No open samples for “${row.title}” — still follow: ${row.platformAction}`,
      )
      await refresh()
    } finally {
      setBusyCause('')
    }
  }

  const copyAction = async (text) => {
    try {
      await navigator.clipboard.writeText(String(text || ''))
      setFlash('Copied platform action.')
    } catch {
      setFlash('Could not copy — select the action text manually.')
    }
  }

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
              purpose: 'Platform cause health + Local AI lessons for adaptive repair',
              nextFocus: rollup.nextFocus,
              learning: rollup.learning,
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
      setExportMsg('Downloaded platform cause health JSON.')
    } catch {
      setExportMsg('Could not download the health export.')
    }
  }

  return (
    <div className="platform-error-health" data-testid="platform-error-health">
      <div className="app-error-log-filters" role="tablist" aria-label="Error log view">
        <button
          type="button"
          className={`btn btn-sm ${view === 'pipeline' ? 'btn-primary' : 'btn-ghost'}`}
          data-testid="app-error-view-pipeline"
          onClick={() => setView('pipeline')}
        >
          Improve uploads
        </button>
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
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="app-error-train-local-ai"
          onClick={trainNow}
        >
          Train Local AI (uploads + errors)
        </button>
        <Link to="/upload" className="btn btn-ghost btn-sm">
          Upload PDF
        </Link>
        <Link to="/official-pyq" className="btn btn-ghost btn-sm">
          PYQ papers
        </Link>
      </div>
      {exportMsg ? <p className="form-hint">{exportMsg}</p> : null}
      {flash ? (
        <p className="form-hint" data-testid="app-error-flash">
          {flash}
        </p>
      ) : null}

      {view === 'pipeline' ? (
        <PipelineErrorImprovementView />
      ) : view === 'platform' ? (
        <>
          <div className="app-error-health-stats" data-testid="app-error-health-stats">
            <span>
              <strong>{stats.score ?? 100}</strong> health score
            </span>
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
            <span>
              <strong>{stats.localAiLessons || learning.lessonCount || 0}</strong> Local AI lessons
            </span>
            <span>
              <strong>{stats.localAiSelfSufficient || learning.selfSufficientScore || 0}</strong> self-sufficient
            </span>
          </div>

          <section className="app-error-cause-board" data-testid="app-error-local-ai" aria-label="Local AI learning">
            <div className="app-error-cause-board-head">
              <strong>Local AI learning</strong>
              <span className="form-hint">
                Learns from upload success/fail, quality auto-repair, Compare question/solution, Error log, and
                resolutions — so suggestions get stronger next time
              </span>
            </div>
            {(learning.sourcesCovered || []).length ? (
              <p className="form-hint">
                Sources learned: {(learning.sourcesCovered || []).join(', ')}
              </p>
            ) : null}
            {(learning.topLessons || []).length === 0 ? (
              <p className="form-hint">
                No lessons yet. Upload a paper, run quality/Compare, then press{' '}
                <strong>Train Local AI (uploads + errors)</strong>.
              </p>
            ) : (
              <ul className="app-error-cause-list app-error-cause-list--compact">
                {(learning.topLessons || []).map((lesson) => (
                  <li
                    key={`learn-${lesson.knownErrorId}`}
                    className={`app-error-cause-item app-error-cause-item--${
                      lesson.preferAuto && lesson.confidence >= 0.55 ? 'ok' : 'warn'
                    }`}
                  >
                    <div className="app-error-cause-pick">
                      <span className="app-error-cause-title">{lesson.title || lesson.knownErrorId}</span>
                      <span
                        className={`upload-history-badge upload-history-badge--${
                          lesson.preferAuto && lesson.confidence >= 0.55 ? 'ok' : 'warn'
                        }`}
                      >
                        {Math.round((lesson.confidence || 0) * 100)}% ·{' '}
                        {lesson.preferAuto ? 'prefer auto-repair' : 'learned fix'}
                      </span>
                    </div>
                    <p className="form-hint">Learned fix: {lesson.bestFix}</p>
                    <p className="form-hint">
                      Auto wins {lesson.autoWins || 0} · manual {lesson.manualWins || 0}
                      {lesson.reopenCount ? ` · came back ${lesson.reopenCount}` : ''}
                      {lesson.sources?.length ? ` · from ${lesson.sources.join(', ')}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {nextFocus ? (
            <section className="app-error-next-focus" data-testid="app-error-next-focus">
              <div className="app-error-cause-board-head">
                <strong>Do this next</strong>
                <span className="form-hint">Highest-impact platform cause — not a single question</span>
              </div>
              <p className="app-error-cause-title">{nextFocus.title}</p>
              <p className="form-hint">Cause: {nextFocus.cause}</p>
              <p className="upload-history-preview">Platform action: {nextFocus.platformAction}</p>
              <div className="app-error-log-fix-row">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void copyAction(nextFocus.platformAction)}
                >
                  Copy action
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busyCause === nextFocus.knownErrorId}
                  onClick={() => void markCausePipelineFixed(nextFocus)}
                >
                  Mark cause pipeline-fixed
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => openCauseSamples(nextFocus.knownErrorId, nextFocus.open > 0 ? 'open' : 'all')}
                >
                  View samples
                </button>
              </div>
            </section>
          ) : (
            <p className="form-hint upload-history-empty" data-testid="app-error-all-clear">
              No open platform gaps. Keep running quality check on new uploads — auto-repair will keep covered
              causes clean.
            </p>
          )}

          <div className="app-error-log-filters">
            <label className="app-error-cause-search">
              Find cause{' '}
              <input
                type="search"
                value={causeQuery}
                onChange={(e) => setCauseQuery(e.target.value.slice(0, 80))}
                placeholder="glued words, figure, math…"
                data-testid="app-error-cause-search"
              />
            </label>
          </div>

          <section className="app-error-cause-board" data-testid="app-error-cause-board" aria-label="Platform backlog">
            <div className="app-error-cause-board-head">
              <strong>Priority backlog (fix the platform)</strong>
              <span className="form-hint">Ranked by impact across papers — close a cause once</span>
            </div>
            {filteredBacklog.length === 0 ? (
              <p className="form-hint upload-history-empty">
                {causeQuery
                  ? 'No backlog rows match that search.'
                  : 'No active platform gaps. Covered causes are listed below.'}
              </p>
            ) : (
              <ul className="app-error-cause-list">
                {filteredBacklog.map((row, index) => (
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
                    <div className="app-error-log-fix-row">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void copyAction(row.platformAction)}
                      >
                        Copy action
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={busyCause === row.knownErrorId}
                        onClick={() => void markCausePipelineFixed(row)}
                        data-testid={`app-error-mark-cause-${row.knownErrorId}`}
                      >
                        Mark cause pipeline-fixed
                      </button>
                    </div>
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
            Sample cases are evidence for a cause. Prefer <strong>Mark cause pipeline-fixed</strong> on the backlog
            after you improve OCR/quality/Compare.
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
                        {entry.paperId ? <span>{entry.pipeline?.paperLabel || `Paper ${entry.paperId}`}</span> : null}
                        {entry.knownErrorId && !entry.paperId && !entry.pipeline ? <span>{entry.knownErrorId}</span> : null}
                      </div>
                    ) : null}
                    {entry.paperId || entry.pipeline ? (
                      <>
                        <p className="upload-history-preview" data-testid="app-error-cause">
                          Problem: {classifyPipelineError(entry).map((id) => pipelineCategory(id).title).join('; ')}
                        </p>
                        <p className="form-hint" data-testid="app-error-prevention">
                          Prevention: {pipelineCategory(classifyPipelineError(entry)[0]).action}
                        </p>
                      </>
                    ) : (
                      <>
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
                      </>
                    )}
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
                        {entry.knownErrorId && !entry.paperId && !entry.pipeline ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={busyCause === entry.knownErrorId}
                            onClick={() =>
                              void markCausePipelineFixed({
                                knownErrorId: entry.knownErrorId,
                                title: entry.cause || entry.knownErrorId,
                                platformAction: entry.prevention || entry.suggestedFix || entry.message,
                              })
                            }
                          >
                            Fix whole cause
                          </button>
                        ) : null}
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
