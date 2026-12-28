/** Footer crops confirmed from the page pixels and still present on this card. */
export function cardHasConfirmedFooterCrop(card) {
  const urls = Array.isArray(card?.footerCropUrls) ? card.footerCropUrls : []
  if (!urls.length) return false
  const blob = [
    card?.text,
    card?.passageText,
    card?.solution,
    ...(Array.isArray(card?.options) ? card.options : []),
  ]
    .map((v) => String(v ?? ''))
    .join('\n')
  return urls.some((url) => url && blob.includes(url))
}

/** Printed Sol. blocks are already bounded by the original page; later picture fitting must keep them. */
export function isPrintedSolutionCrop(card, url) {
  const raw = String(url ?? '')
  const at = raw.indexOf('?')
  if (at < 0 || !raw.includes('/api/official-pyq/original/crops/')) return false
  const params = new URLSearchParams(raw.slice(at + 1))
  if (params.get('printed_solution') === '1') return true
  const fromPrinted =
    card?.editSource === 'auto_printed_solution_crop' ||
    card?.autoFix?.source === 'auto_printed_solution_crop' ||
    (Array.isArray(card?.editHistory) &&
      card.editHistory.some((h) => h?.card?.editSource === 'auto_printed_solution_crop'))
  if (!fromPrinted) return false
  // Older picture fitting dropped the marker. The Sol. locator always uses these side edges.
  return (
    Math.abs(Number(params.get('x0')) - 0.08) < 0.0002 &&
    Math.abs(Number(params.get('x1')) - 0.94) < 0.0002 &&
    String(card?.solution ?? '').includes(raw)
  )
}
