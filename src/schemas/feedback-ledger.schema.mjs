const VALID_TYPES = new Set([
  'hard_constraint',
  'subjective_opinion',
  'performance_metric',
  'team_lead_review',
]);

export function validateFeedbackEntry(entry) {
  const errors = [];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { ok: false, errors: ['feedback entry must be an object'] };
  }
  for (const key of ['recorded_at', 'blogger_id', 'feedback_type', 'source_role', 'summary']) {
    if (!entry[key] || typeof entry[key] !== 'string') {
      errors.push(`missing/invalid string field: ${key}`);
    }
  }
  if (entry.feedback_type && !VALID_TYPES.has(entry.feedback_type)) {
    errors.push(`invalid feedback_type: ${entry.feedback_type}`);
  }
  if (entry.feedback_type === 'performance_metric') {
    if (!entry.metrics || typeof entry.metrics !== 'object') {
      errors.push('performance_metric requires metrics object');
    }
    if (!entry.topic_id || typeof entry.topic_id !== 'string') {
      errors.push('performance_metric requires topic_id');
    }
  }
  return { ok: errors.length === 0, errors };
}
