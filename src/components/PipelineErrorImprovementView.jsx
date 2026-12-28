import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  APP_ERROR_LOG_EVENT,
  formatAppErrorWhen,
  labelAppErrorSource,
  listAppErrors,
} from '../utils/appErrorLog.js'
import {
  buildPipelineErrorReport,
  formatPipelineErrorReport,
  markPipelineImprovement,
  pipelinePaperLabel,
  removePipelineImprovement,
} from '../utils/officialPyqPipelineErrors.js'

const SOURCE_NAMES = {
  quality_check: 'Quality check',
  compare_question: 'Compare question',
  compare_solution: 'Compare solution',
  user_report: 'User report',
  upload: 'Upload / automatic repair',
  runtime: 'App error',
  hybrid: 'Hybrid AI',
  other: 'Other',
}

function downloadText(text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `testvantage-pipeline-report-${new Date().toISOString().slice(0, 10)}.txt`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function PipelineErrorImprovementView() {
  const [data, setData] = useState({ entries: [], papers: [] })
  const [loading, setLoading] = useState(true)
  const [paperId, setPaperId] = useState('')
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [revision, setRevision] = useState(0)
  const [message, setMessage] = useState('')
  const [fallback, setFallback] = useState('')
  const [notes, setNotes] = useState({})

  const refresh = useCallback(async () => {
    try {
      const entries = await listAppErrors({ limit: 500 })
      let papers = []
      try {
        const store = await import('../utils/officialPyqPendingStore.js')
        papers = store.loadOfficialPyqPendingPapers()
      } catch {
        /* show the saved log even if papers cannot be loaded */
      }
      setData({ entries, papers })
    } catch {
      setMessage('Could not load the error report. Press Refresh to try again.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    let timer = null
    const changed = () => {
      clearTimeout(timer)
      timer = setTimeout(() => void refresh(), 400)
    }
    window.addEventListener(APP_ERROR_LOG_EVENT, changed)
    return () => {
      clearTimeout(timer)
      window.removeEventListener(APP_ERROR_LOG_EVENT, changed)
    }
  }, [refresh])

  const report = useMemo(
    () => buildPipelineErrorReport(data.entries, data.papers, { paperId }),
    // revision reloads saved improvement markers
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, paperId, revision],
  )

  const paperOptions = useMemo(() => {
    const map = new Map(report.papers.map((p) => [p.id, p.label]))
    for (const e of data.entries) {
      if (e.paperId && !map.has(e.paperId)) {
        map.set(e.paperId, e.pipeline?.paperLabel || pipelinePaperLabel(null, `Removed paper (${e.paperId})`))
      }
    }
    return [...map].map(([id, label]) => ({ id, label }))
  }, [report.papers, data.entries])

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return report.rows.filter((r) => {
      if (filter === 'remaining' && !r.remaining) return false
      if (filter === 'missed' && !r.missed) return false
      if (filter === 'open' && !r.open) return false
      if (filter === 'multiple' && r.papers.length < 2) return false
      if (filter === 'returned' && !r.improvement?.returned && !r.recurred) return false
      if (!q) return true
      return [
        r.title, r.stage, r.action,
        ...r.papers.map((p) => p.label),
        ...r.cases.flatMap((c) => c.messages),
      ].join(' ').toLowerCase().includes(q)
    })
  }, [report.rows, filter, query])

  const copy = async (selected) => {
    const text = formatPipelineErrorReport(selected)
    try {
      await navigator.clipboard.writeText(text)
      setFallback('')
      setMessage('Report copied. Paste it into a chat to ask for a fix to the upload process.')
    } catch {
      setFallback(text)
      setMessage('Select and copy the report below.')
    }
  }

  const mark = (row) => {
    if (markPipelineImprovement(row.id, notes[row.id] || '')) {
      setRevision((n) => n + 1)
      setNotes((n) => ({ ...n, [row.id]: '' }))
      setMessage(`Now watching “${row.title}” in later uploads. Existing question errors keep their current status.`)
    } else {
      setMessage('Could not save this improvement.')
    }
  }

  return (
    <section className="pipeline-error-view" data-testid="pipeline-error-view">
      <p className="form-hint">
        Similar errors are grouped by the problem reported. Start at the top to improve future uploads.
        Errors that automatic repair fixed are included, because preventing them makes the first upload better.
      </p>
      <div className="app-error-log-filters">
        <label>
          Paper{' '}
          <select value={paperId} onChange={(e) => setPaperId(e.target.value)} data-testid="pipeline-paper-filter">
            <option value="">All papers</option>
            {paperOptions.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label>
          Show{' '}
          <select value={filter} onChange={(e) => setFilter(e.target.value)} data-testid="pipeline-type-filter">
            <option value="all">All recorded problems</option>
            <option value="open">Still open</option>
            <option value="remaining">Not fixed by automatic repair</option>
            <option value="missed">Found only by Compare or user report</option>
            <option value="multiple">Across several papers</option>
            <option value="returned">Came back after a fix</option>
          </select>
        </label>
        <label className="app-error-cause-search">
          Search{' '}
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value.slice(0, 100))}
            placeholder="missing questions, pictures…" data-testid="pipeline-search" />
        </label>
      </div>
      <div className="app-error-log-fix-row">
        <button type="button" className="btn btn-primary btn-sm" disabled={!rows.length} onClick={() => void copy(rows)}>
          Copy improvement report
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={!rows.length}
          onClick={() => downloadText(formatPipelineErrorReport(rows))}>
          Download report
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refresh()}>Refresh</button>
      </div>
      {message ? <p className="form-hint" role="status">{message}</p> : null}
      {fallback ? (
        <textarea readOnly value={fallback} aria-label="Pipeline improvement report"
          style={{ width: '100%', minHeight: 160 }} onFocus={(e) => e.target.select()} />
      ) : null}
      {report.recovered > 0 ? (
        <p className="form-hint" data-testid="pipeline-recovered">
          Includes {report.recovered} earlier upload problem(s) recovered from saved papers.
        </p>
      ) : null}
      {loading ? <p className="form-hint">Loading errors…</p> : null}
      {!loading && !rows.length ? (
        <p className="form-hint upload-history-empty">No recorded problems match this selection.</p>
      ) : null}
      <ol className="app-error-cause-list" style={{ listStyle: 'none', padding: 0 }}>
        {rows.map((r, i) => (
          <li key={r.id} className={`app-error-cause-item app-error-cause-item--${r.remaining || r.open ? 'warn' : 'ok'}`}
            data-testid={`pipeline-group-${r.id}`} style={{ marginBottom: 10, overflowWrap: 'anywhere' }}>
            <div className="app-error-cause-title">#{i + 1} {r.title}</div>
            <p className="form-hint">Where to improve: <strong>{r.stage}</strong></p>
            <p className="form-hint">
              {r.caseCount} affected case(s) · {r.papers.length} paper(s) · {r.open} with open errors
              {r.remaining ? ` · ${r.remaining} not fixed by automatic repair` : ''}
              {r.missed ? ` · ${r.missed} found only by Compare or user report` : ''}
              {' · '}last {formatAppErrorWhen(r.lastSeenAt)}
            </p>
            <p className="upload-history-preview">{r.action}</p>
            {r.papers.length ? (
              <p className="form-hint">
                {r.papers.map((p) => `${p.label}${p.questions.length ? ` — Q ${p.questions.join(', ')}` : ''}`).join('; ')}
              </p>
            ) : null}
            {r.improvement ? (
              <p className="form-hint" data-testid="pipeline-improvement-status">
                <strong>Improvement marked {formatAppErrorWhen(r.improvement.at)}.</strong>{' '}
                {r.improvement.note ? `${r.improvement.note} ` : ''}
                {r.improvement.returned
                  ? `This problem came back ${r.improvement.returned} time(s): ${r.improvement.returnedPapers.join(', ')}.`
                  : r.improvement.laterUploads
                    ? `Not recorded in ${r.improvement.laterUploads} later upload(s).`
                    : 'Waiting for a later upload.'}
              </p>
            ) : null}
            <details>
              <summary>Show examples and details</summary>
              <p className="form-hint">Found by: {r.sources.map((s) => SOURCE_NAMES[s] || labelAppErrorSource({ source: s })).join(', ')}</p>
              {r.extractionSources.length ? <p className="form-hint">PDF reading method: {r.extractionSources.join(', ')}</p> : null}
              <ul style={{ paddingLeft: 20 }}>
                {r.cases.slice(0, 30).map((c) => (
                  <li key={c.key} style={{ marginBottom: 8 }}>
                    <strong>{c.label}{c.question ? ` · Q ${c.question}` : ''}</strong>
                    {' — '}{c.remaining ? 'Not fixed by automatic repair' : c.open ? 'Still open' : 'Closed'}
                    {c.missed ? ' · No matching automatic check recorded' : ''}
                    {c.messages.map((m) => <div key={m}>{m}</div>)}
                    {c.details?.summary ? <div className="form-hint">{c.details.summary}</div> : null}
                    {c.outcome ? <div className="form-hint">Result: {c.outcome}</div> : null}
                    {c.currentQuality ? (
                      <div className="form-hint">
                        Current saved quality check for this paper: {c.currentQuality === 'passed' ? 'passed' : 'has errors'}.
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
              {r.cases.length > 30 ? <p className="form-hint">Showing 30 of {r.cases.length} cases. Choose one paper to narrow the list.</p> : null}
              <p className="form-hint">Related code: {r.files.join(', ')}</p>
              <div className="app-error-log-fix-row">
                <input className="app-error-log-note" aria-label={`Improvement note for ${r.title}`}
                  placeholder="What was changed in the upload process?"
                  value={notes[r.id] || ''}
                  onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value.slice(0, 300) }))} />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => mark(r)}>
                  Watch after pipeline fix
                </button>
                {r.improvement ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
                    if (removePipelineImprovement(r.id)) setRevision((n) => n + 1)
                  }}>Stop watching</button>
                ) : null}
              </div>
              <p className="form-hint">Use this after changing the upload process to see whether the problem returns. It does not change any paper.</p>
            </details>
            <div className="app-error-log-fix-row">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy([r])}>Copy this problem</button>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}
