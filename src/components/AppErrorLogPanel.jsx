import { useEffect } from 'react'
import { countOpenAppErrors } from '../utils/appErrorLog.js'
import PlatformErrorHealthView from './PlatformErrorHealthView.jsx'

/**
 * Modal shell around platform error health (Upload page quick access).
 * @param {{ open: boolean, onClose: () => void }} props
 */
export default function AppErrorLogPanel({ open, onClose }) {
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  let openCount = 0
  try {
    openCount = countOpenAppErrors()
  } catch {
    openCount = 0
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
              Fix causes in the pipeline (OCR → quality → Compare), not one question at a time.{' '}
              {openCount ? `${openCount} open samples.` : 'No open samples.'}
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <PlatformErrorHealthView />
        <div className="upload-history-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
