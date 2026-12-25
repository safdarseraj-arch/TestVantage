/**
 * Upload progress after "Done 100%": the split, booklet check, merge, quality check and PDF store
 * each show their own step name, and the stall watchdog gives them a longer window than Mathpix.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = process.cwd()
const importSrc = fs.readFileSync(path.join(root, 'src/utils/officialPyqImportFile.js'), 'utf8')
const pageSrc = fs.readFileSync(path.join(root, 'src/pages/OfficialPyqPending.jsx'), 'utf8')

test('post-OCR steps report a name and yield to the browser before heavy work', () => {
  assert.match(importSrc, /async function reportStep\(io, label\) \{[\s\S]*?io\?\.onProgress\?\.\(100, label\)/)
  assert.match(importSrc, /await new Promise\(\(resolve\) => setTimeout\(resolve, 0\)\)/, 'each step yields so timers and paint run')
  for (const label of ['Splitting questions…', 'Checking for an institute solutions booklet…', 'Merging the solutions PDF…', 'Checking quality…']) {
    assert.ok(importSrc.includes(label), `step "${label}" is shown`)
  }
  assert.match(importSrc, /await reportStep\(io, 'Splitting questions…'\)[\s\S]{0,200}finalizePendingImport\(/, 'split step runs before finalize (single file)')
  assert.match(importSrc, /await reportStep\(io, 'Splitting questions…'\)\s*\n\s*const finalized = await finalizePendingImport\(/, 'split step runs before finalize (multi part)')
  assert.match(importSrc, /async function finalizePendingImport\(result, meta, io = \{\}\)/)
  assert.equal((importSrc.match(/finalizePendingImport\(/g) || []).length, 4, 'every caller passes io through (definition + 3 calls)')
})

test('the watchdog gives the browser-side steps 10 minutes, and keeps the 2-minute Mathpix window', () => {
  const after = Number((pageSrc.match(/const UPLOAD_STALL_AFTER_OCR_MS = ([\d_]+)/)?.[1] ?? '0').replace(/_/g, ''))
  const mathpix = Number((pageSrc.match(/const UPLOAD_STALL_MS = ([\d_]+)/)?.[1] ?? '0').replace(/_/g, ''))
  assert.ok(after >= 600_000, `after-OCR window ${after} ms covers a long split and save`)
  assert.equal(mathpix, 120_000, 'Mathpix window is unchanged')
  assert.match(pageSrc, /afterOcr = !geminiPhase && isAfterOcrUploadLabel\(progressLabel\)/)
  assert.match(pageSrc, /\/split\|booklet\|merging\|quality\|storing\|saving\/i/, 'split, booklet, merge, quality and store labels count as after-OCR')
  assert.match(pageSrc, /stallMs = geminiPhase \? UPLOAD_STALL_GEMINI_MS : afterOcr \? UPLOAD_STALL_AFTER_OCR_MS : UPLOAD_STALL_MS/)
})

test('a stopped upload names the step it stopped on, not always the Mathpix message', () => {
  assert.match(pageSrc, /uploadStalledMessageRef\.current = stallMessage/)
  assert.match(pageSrc, /setError\(uploadStalledMessageRef\.current \|\| UPLOAD_STALLED_MESSAGE\)/)
  assert.match(pageSrc, /UPLOAD_STALLED_AFTER_OCR_MESSAGE =[\s\S]{0,260}check the Pending list before you upload/)
  assert.match(pageSrc, /UPLOAD_STALLED_MESSAGE =[\s\S]{0,200}no second OCR bill/, 'Mathpix message unchanged')
})
