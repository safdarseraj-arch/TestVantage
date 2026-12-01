/**
 * Full-page platform error health — cause backlog for product perfection.
 */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import PlatformErrorHealthView from '../components/PlatformErrorHealthView.jsx'
import { APP_ERROR_LOG_EVENT, countOpenAppErrors } from '../utils/appErrorLog.js'

export default function AdminErrorLog() {
  const [openCount, setOpenCount] = useState(() => {
    try {
      return countOpenAppErrors()
    } catch {
      return 0
    }
  })

  useEffect(() => {
    const sync = () => {
      try {
        setOpenCount(countOpenAppErrors())
      } catch {
        /* ignore */
      }
    }
    sync()
    window.addEventListener(APP_ERROR_LOG_EVENT, sync)
    return () => window.removeEventListener(APP_ERROR_LOG_EVENT, sync)
  }, [])

  return (
    <div className="page" data-testid="admin-error-log-page">
      <header className="page-header">
        <h1>Platform error health</h1>
        <p className="form-hint">
          Ranked causes for health diagnosis, auto-repair, and suggested fixes. Local AI learns from uploads,
          quality, Compare question/solution, Error log, and resolutions — so the next similar problem gets a
          stronger repair. Use <strong>Do this next</strong> and{' '}
          <strong>Train Local AI (uploads + errors)</strong>.
          {openCount > 0 ? ` ${openCount} open samples.` : ' No open samples.'}
        </p>
        <p>
          <Link to="/upload" className="btn btn-ghost">
            Upload PDF
          </Link>{' '}
          <Link to="/admin" className="btn btn-ghost">
            OCR Settings
          </Link>
        </p>
      </header>
      <section className="card platform-error-health-page" data-testid="admin-error-log-open">
        <PlatformErrorHealthView />
      </section>
    </div>
  )
}
