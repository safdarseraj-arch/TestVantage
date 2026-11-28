/**
 * Same “Run quality check and fix” as Official PYQ — for Question Bank Draft uploads.
 */
import { useState } from 'react'
import {
  localQualityListMark,
  persistBankDraftsQualityRun,
  questionNeedsUploadQualityCheck,
  questionUploadQualityIsCurrent,
} from '../utils/bankLocalQuality.js'

/**
 * @param {{ drafts: any[], onChanged?: () => void }} props
 */
export default function BankLocalQualityCheck({ drafts, onChanged }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')

  const needing = (Array.isArray(drafts) ? drafts : []).filter(questionNeedsUploadQualityCheck)
  const unchecked = needing.filter((q) => !questionUploadQualityIsCurrent(q))
  const failed = needing.filter((q) => q.localQuality?.passed === false)

  async function onRun() {
    if (busy || !needing.length) return
    setBusy(true)
    setError('')
    setNote('Running quality check and fix…')
    try {
      // Yield so the button can show “Checking…”
      await new Promise((r) => window.setTimeout(r, 0))
      const result = persistBankDraftsQualityRun({
        ids: needing.map((q) => String(q.id)),
        onlyNeeding: true,
      })
      onChanged?.()
      const mark = localQualityListMark(result.quality)
      setNote(
        result.checked === 0
          ? 'No OCR Draft questions need a quality check.'
          : `Quality check finished on ${result.checked} Draft question(s). ${
              result.failed
                ? `${result.failed} still need a look.`
                : 'All passed.'
            }${mark ? ` ${mark}` : ''} Fixed ${result.changed} card(s).`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Quality check could not finish. Try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!needing.length) return null

  return (
    <div className="bank-local-quality" data-testid="bank-local-quality">
      <p className="form-hint">
        Same as Official PYQ: <strong>Run quality check and fix</strong> is local only. It cleans common OCR
        problems on questions and solutions before you Publish. OCR / Word / image Drafts must pass this check.
      </p>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        data-testid="bank-quality-check-button"
        disabled={busy}
        aria-busy={busy}
        onClick={() => void onRun()}
      >
        {busy
          ? 'Checking…'
          : unchecked.length || failed.length
            ? `Run quality check and fix (${needing.length})`
            : 'Re-run quality check and fix'}
      </button>
      {unchecked.length ? (
        <span className="cc-sub" data-testid="bank-quality-status">
          {unchecked.length} Draft(s) not quality-checked yet
        </span>
      ) : failed.length ? (
        <span className="cc-sub" data-testid="bank-quality-status">
          Quality checked by local AI — not passed ({failed.length})
        </span>
      ) : (
        <span className="cc-sub" data-testid="bank-quality-status">
          Quality checked by local AI — passed
        </span>
      )}
      {note ? (
        <p className="form-hint" role="status">
          {note}
        </p>
      ) : null}
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
