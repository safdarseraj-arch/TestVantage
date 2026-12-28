/** JEE Main Paper 1: from 2025, 20 MCQ + 5 numerical questions per subject (75 total).
 * Earlier papers had 20 MCQ + 10 numerical questions per subject (90 total). */
export function jeeMainQuestionTotal(paper) {
  const confirmed = Number(paper?.uploadConfirmedExpected) || 0
  if (confirmed === 75 || confirmed === 90) return confirmed
  const admin = Number(paper?.adminFacts?.totalQuestions) || 0
  if (admin === 75 || admin === 90) return admin
  const year = Number(paper?.year) || Number(String(paper?.pyqDate || '').slice(0, 4)) || 0
  if (year >= 2025) return 75
  if (!year && Number(paper?.expectedQuestionCount) === 75) return 75
  return 90
}

export function isJeeMain75(paper) {
  return paper?.exam === 'jee-main' && jeeMainQuestionTotal(paper) === 75
}

/** JEE Main numbers Mathematics first, then Physics, then Chemistry, even when separate subject PDFs were merged in another order. */
export function jeeMainFollowsPrintedNumbering(paper, questions) {
  if (paper?.exam !== 'jee-main' || !Array.isArray(questions) || !questions.length) return false
  const per = jeeMainQuestionTotal(paper) / 3
  const order = ['mathematics', 'physics', 'chemistry']
  return questions.every((q, i) => {
    const n = Number(q?.pyqSlot ?? q?.questionNumber ?? i + 1)
    return n >= 1 && n <= per * 3 && String(q?.subject || '').toLowerCase() === order[Math.floor((n - 1) / per)]
  })
}
