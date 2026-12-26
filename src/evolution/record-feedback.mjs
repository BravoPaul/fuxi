import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../lib/csv.mjs';
import { computePCQI, computeSLR, computeWCM } from '../lib/stats.mjs';
import { validateFeedbackEntry } from '../schemas/feedback-ledger.schema.mjs';

/**
 * Records team lead verdicts, blogger feedback (strictly separating `hard_constraint`
 * from `subjective_opinion`), and post-publish performance metrics (`T+24h` / `T+7d`).
 */
export function recordFeedback({ fuxiRoot, entry }) {
  const normalized = {
    recorded_at: entry.recorded_at || new Date().toISOString(),
    ...entry,
  };
  const check = validateFeedbackEntry(normalized);
  if (!check.ok) {
    throw new Error(`Invalid feedback entry: ${check.errors.join('; ')}`);
  }

  const bDir = path.join(fuxiRoot, 'data/bloggers', normalized.blogger_id);
  const profilePath = path.join(bDir, 'profile.json');
  if (!fs.existsSync(profilePath)) {
    throw new Error(`Unknown blogger_id: ${normalized.blogger_id}`);
  }
  const profile = readJson(profilePath);

  // If performance_metric, compute derived SLR/WCM/PCQI automatically when missing
  if (normalized.feedback_type === 'performance_metric') {
    const m = normalized.metrics;
    const slr = m.slr_7d ?? computeSLR(m.saves_7d, m.likes_7d);
    const med = m.author_med_likes ?? profile.metrics_baseline.author_median_likes;
    const wcm = m.wcm_7d ?? (med ? computeWCM(m.likes_7d, med) : null);
    const pcqi = m.pcqi_7d ?? computePCQI({
      fans: m.fans ?? profile.metrics_baseline.fans ?? 0,
      likes: m.likes_7d ?? 0,
      saves: m.saves_7d ?? 0,
      comments: m.comments_7d ?? 0,
      shares: m.shares_7d ?? 0,
      reads: m.reads_7d ?? null,
      authorMedianLikes: med,
      authorNoteCount: profile.metrics_baseline.total_archived_notes ?? 0,
    });
    normalized.metrics = { ...m, slr_7d: slr, wcm_7d: wcm, pcqi_7d: pcqi };
  }

  // Append to blogger's immutable feedback ledger
  const ledgerPath = path.join(bDir, 'feedback-ledger.jsonl');
  fs.appendFileSync(ledgerPath, JSON.stringify(normalized) + '\n', 'utf8');

  let sideEffect = 'ledger_only';

  // Critical separation:
  // - hard_constraint => update profile.hard_boundaries immediately!
  // - subjective_opinion => NEVER mutate weights; append to strategy/hypotheses.json for data validation!
  if (normalized.feedback_type === 'hard_constraint') {
    const text = String(normalized.constraint || normalized.summary).trim();
    if (!profile.hard_boundaries.includes(text)) {
      profile.hard_boundaries.push(text);
      writeJson(profilePath, profile);
    }
    sideEffect = 'updated_hard_boundaries';
  } else if (normalized.feedback_type === 'subjective_opinion') {
    const hypPath = path.join(fuxiRoot, 'data/strategy/hypotheses.json');
    const store = readJson(hypPath, { updatedAt: null, hypotheses: [] });
    const hypId = `HYP-${String(store.hypotheses.length + 1).padStart(3, '0')}`;
    store.hypotheses.push({
      hypothesis_id: hypId,
      created_at: normalized.recorded_at,
      blogger_id: normalized.blogger_id,
      source_role: normalized.source_role,
      topic_id: normalized.topic_id || null,
      statement: normalized.summary,
      status: 'open_pending_data',
      evidence_count: 0,
      outcome_summary: null,
    });
    store.updatedAt = new Date().toISOString();
    writeJson(hypPath, store);
    sideEffect = `queued_hypothesis:${hypId}`;
  }

  return { ok: true, sideEffect, entry: normalized };
}
