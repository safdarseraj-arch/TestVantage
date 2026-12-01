/**
 * Staff page for the durable Error log (quality, Compare, upload, reports, crashes).
 */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import AppErrorLogPanel from '../components/AppErrorLogPanel.jsx'
import { countOpenAppErrors } from '../utils/appErrorLog.js'

export default function AdminErrorLog() {
  const [open, setOpen] = useState(true)
  const [openCount, setOpenCount] = useState(() => {
    try {
      return countOpenAppErrors()
    } catch {
      return 0
    }
  })

  useEffect(() => {
    try {
      setOpenCount(countOpenAppErrors())
    } catch {
      /* ignore */
    }
  }, [open])

  return (
    <div className="page" data-testid="admin-error-log-page">
      <header className="page-header">
        <h1>Platform error health</h1>
        <p className="form-hint">
          Ranked causes from quality check, Compare, upload, Hybrid AI, reports, and crashes — so you can harden
          the pipeline (OCR → repair → Compare), not chase one question. Auto-fixed causes mean the platform already
          handles them.
          {openCount > 0 ? ` ${openCount} open samples.` : ' No open samples.'}
        </p>
        <p>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="admin-error-log-open"
            onClick={() => {
              try {
                setOpenCount(countOpenAppErrors())
              } catch {
                /* ignore */
              }
              setOpen(true)
            }}
          >
            Open cause backlog{openCount > 0 ? ` (${openCount} samples)` : ''}
          </button>{' '}
          <Link to="/upload" className="btn btn-ghost">
            Upload PDF
          </Link>{' '}
          <Link to="/admin" className="btn btn-ghost">
            OCR Settings
          </Link>
        </p>
      </header>
      <AppErrorLogPanel
        open={open}
        onClose={() => {
          setOpen(false)
          try {
            setOpenCount(countOpenAppErrors())
          } catch {
            /* ignore */
          }
        }}
      />
      {!open ? (
        <section className="card">
          <p className="form-hint">
            The panel is closed. Open the <strong>cause backlog</strong> to see which error types need a platform fix.
          </p>
        </section>
      ) : null}
    </div>
  )
}
