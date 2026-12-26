import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from '../lib/csv.mjs';
import { computeSLR, computeWCM, median, round } from '../lib/stats.mjs';
import { normalizeZhText, sanitizeIdSegment } from '../lib/text-similarity.mjs';
import { validateBloggerProfile } from '../schemas/blogger-profile.schema.mjs';

const DEFAULT_REMOTE_URL = 'https://showme.datapartage.com';
const DEFAULT_SESSION_FILE = '/Users/kun/antigravity/showme/.showme-cli-session.json';

function readCachedToken(sessionFile, baseUrl) {
  if (!fs.existsSync(sessionFile)) {
    throw new Error(`ShowMe session file not found: ${sessionFile}`);
  }
  const raw = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
  const entry = raw?.[baseUrl] || raw?.[baseUrl.replace(/\/+$/, '')] || raw?.[baseUrl + '/'];
  const token = entry?.token;
  if (!token || typeof token !== 'string') {
    throw new Error(`No cached session token for ${baseUrl} in session file`);
  }
  return token;
}

async function readonlyGet(baseUrl, apiPath, token) {
  const url = `${baseUrl.replace(/\/+$/, '')}${apiPath}`;
  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await resp.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!resp.ok) {
    const errMsg = json?.error || json?.message || `HTTP ${resp.status}`;
    const err = new Error(`GET ${apiPath} failed (${resp.status}): ${errMsg}`);
    err.status = resp.status;
    throw err;
  }
  return json;
}

function inferArchetype(creator) {
  const text = [
    creator?.roleTitle,
    creator?.agentName,
    creator?.accountPlan?.positioningTitle,
    creator?.accountPlan?.whatWeBuild,
    ...(creator?.memories || []).map((m) => m?.content || ''),
    creator?.xhsDiagnosis?.summary || '',
  ]
    .filter(Boolean)
    .join(' ');

  if (/成分|配方|备案|文献|phd|博士|科研|药理|浓度/.test(text)) return 'B1';
  if (/产品经理|开发|行业|内幕|锐评|乙方|pm|品牌方/.test(text)) return 'B2';
  if (/备忘录|清单|干货|抄作业|公式|攻略/.test(text)) return 'B3';
  if (/购物|图鉴|olive|购物车|红黑榜|横评|平替|空瓶/.test(text)) return 'B5';
  if (/油痘|痘肌|敏肌|敏感|脂皮|玫瑰|实测|上岸|日记|干皮|混油|混干|肤质/.test(text)) return 'B4';
  return 'B3';
}

function defaultTemplatesForArchetype(arch) {
  const map = {
    B1: ['T2', 'T1', 'T4', 'T7'],
    B2: ['T3', 'T7', 'T8', 'T2'],
    B3: ['T1', 'T4', 'T5', 'T9'],
    B4: ['T9', 'T6', 'T2', 'T5'],
    B5: ['T6', 'T5', 'T3', 'T7'],
    B6: ['T1', 'T5', 'T6'],
  };
  return map[arch] || ['T1', 'T2', 'T5', 'T6'];
}

function extractHardBoundaries(creator) {
  const b = creator?.onboardingProfile?.boundaries || {};
  const list = [];
  if (b.canShowFace === false) list.push('不露脸拍摄/出镜');
  if (b.canShowFace === true) list.push('可真人露脸（MVP图文优先不强依赖真人出镜）');
  if (b.canRecordVoice === false) list.push('仅文字不出声');
  if (b.canShootWorkplace === false) list.push('仅居家/桌面场景，不拍门店或外部场地');
  if (b.noFace !== undefined && b.noFace === true) list.push('不露脸拍摄/出镜');
  const noteText = String(b.notes || b.customNote || b.other || '').trim();
  if (noteText) list.push(`博主备注边界：${noteText}`);
  for (const m of creator?.memories || []) {
    if (m?.category && /边界|禁忌|不能|不接|肤质|限制/.test(m.category)) {
      const c = String(m.content || '').trim();
      if (c) list.push(c);
    }
  }
  return [...new Set(list)];
}

function detectFormat(creator, notes) {
  const total = notes.length;
  const videos = notes.filter((n) => n.type === 'video' || n.contentFormat === 'video_script').length;
  const ratio = total > 0 ? round(videos / total, 2) : 0;
  return {
    primaryFormat: total > 0 && ratio >= 0.7 ? 'video' : 'image_text',
    videoRatio: ratio,
    totalNotes: total,
    videoNotes: videos,
    imageNotes: total - videos,
  };
}

function mergeArchivedNotes(recentNotes = [], platformPosts = [], diagSamples = []) {
  const byKey = new Map();
  const pushNote = (n, origin) => {
    if (!n) return;
    const rawTitle = String(n.title || '').trim();
    const noteId = String(n.noteId || n.id || '').trim();
    const normTitle = normalizeZhText(rawTitle);
    const key = noteId && !noteId.startsWith('post-') ? `id:${noteId}` : (normTitle ? `t:${normTitle}` : '');
    if (!key) return;
    const likes = Number(n.likes ?? n.metrics?.likes ?? 0) || 0;
    const saves = Number(n.collected ?? n.saves ?? n.metrics?.saves ?? n.metrics?.collected ?? 0) || 0;
    const comments = Number(n.comments ?? n.metrics?.comments ?? 0) || 0;
    const shares = Number(n.shares ?? n.metrics?.shares ?? 0) || 0;
    const entry = {
      note_id: noteId || null,
      origin,
      title: rawTitle || '（无标题）',
      type: n.type === 'video' || n.contentFormat === 'video_script' ? 'video' : 'image_text',
      publish_date: n.publishDateStr || n.publishedAt || n.dateStr || n.timeDesc || null,
      likes,
      saves,
      comments,
      shares,
      slr: computeSLR(saves, likes),
      desc_snippet: String(n.fullDesc || n.descSnippet || n.body || '').replace(/\s+/g, ' ').trim().slice(0, 260),
      tags: Array.isArray(n.tags) ? n.tags.slice(0, 12) : [],
      note_url: n.noteUrl || (noteId && /^[a-f0-9]{16,}$/i.test(noteId) ? `https://www.xiaohongshu.com/explore/${noteId}` : null),
      top_comments: Array.isArray(n.topComments)
        ? n.topComments.slice(0, 8).map((c) => (typeof c === 'string' ? c : String(c?.content || ''))).filter(Boolean)
        : [],
    };
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, entry);
    } else {
      // Keep richer metadata
      if ((entry.desc_snippet?.length || 0) > (existing.desc_snippet?.length || 0)) existing.desc_snippet = entry.desc_snippet;
      if (entry.likes > existing.likes) existing.likes = entry.likes;
      if (entry.saves > existing.saves) existing.saves = entry.saves;
      if (entry.comments > existing.comments) existing.comments = entry.comments;
      if (entry.shares > existing.shares) existing.shares = entry.shares;
      if (!existing.note_url && entry.note_url) existing.note_url = entry.note_url;
      if (!existing.publish_date && entry.publish_date) existing.publish_date = entry.publish_date;
      if (entry.top_comments.length > existing.top_comments.length) existing.top_comments = entry.top_comments;
      existing.slr = computeSLR(existing.saves, existing.likes);
    }
  };

  for (const n of recentNotes) pushNote(n, 'showme_recent_notes');
  for (const p of platformPosts) pushNote(p, 'showme_xhs_posts');
  for (const d of diagSamples) pushNote(d, 'showme_diagnosis_sample');

  return [...byKey.values()].sort((a, b) => {
    const da = String(a.publish_date || '');
    const db = String(b.publish_date || '');
    if (da !== db) return db.localeCompare(da);
    return b.likes - a.likes;
  });
}

function buildMemoryDigest(profile, notes) {
  const topNotes = [...notes].sort((a, b) => b.likes - a.likes).slice(0, 5);
  const recentNotes = notes.slice(0, 8);
  const lines = [
    `# 博主长期记忆摘要 · ${profile.name}（\`${profile.blogger_id}\`）`,
    '',
    `- **机构**：${profile.org_name} ｜ **小红书昵称/ID**：${profile.xhs_handle || '未知'}`,
    `- **垂直赛道 / 主形态**：${profile.vertical} / ${profile.format}（视频占比 ${(profile.source_meta?.format_breakdown?.videoRatio ?? 0) * 100}%）`,
    `- **推断原型**：\`${profile.archetype}\` ｜ **推荐模板**：${profile.preferred_templates.map((t) => `\`${t}\``).join(' / ')}`,
    `- **粉丝 / 基线中位赞 / 基线中位 SLR**：${profile.metrics_baseline.fans ?? '未知'} / ${profile.metrics_baseline.author_median_likes ?? '未知'} / ${profile.metrics_baseline.baseline_slr ?? '未知'}（归档 ${notes.length} 篇）`,
    `- **商业模式**：${profile.organic_only ? 'MVP 纯自然流测试（零商单）' : '含商单'}`,
    '',
    '## 人设定位与内容支柱',
    `- **定位**：${profile.positioning || '待补充'}`,
    `- **支柱**：${profile.content_pillars.length ? profile.content_pillars.join(' ｜ ') : '待补充'}`,
    `- **角色头衔 / 口号**：${profile.source_meta?.role_title || '—'} / ${profile.source_meta?.agent_slogan || '—'}`,
    '',
    '## 硬边界约束（匹配阶段强制执行）',
    ...(profile.hard_boundaries.length ? profile.hard_boundaries.map((b) => `- ${b}`) : ['- 暂无显式限制，默认图文零露脸亦可产出']),
    '',
    '## 历史记忆条目（来自 ShowMe）',
    ...(profile.source_meta?.memories?.length
      ? profile.source_meta.memories.map((m) => `- \`[${m.category || 'general'}]\` ${m.content}`)
      : ['- 无']),
    '',
    '## 历史表现最佳 Top 5 笔记',
    ...(topNotes.length
      ? topNotes.map((n, i) => `${i + 1}. **${n.title}**（赞 ${n.likes} / 藏 ${n.saves} / SLR ${n.slr ?? '—'} / ${n.publish_date || '无日期'}）`)
      : ['- 暂无历史笔记']),
    '',
    '## 最近发布 8 篇（用于历史避重）',
    ...(recentNotes.length
      ? recentNotes.map((n) => `- ${n.publish_date || '无日期'}｜${n.title}（${n.type}，赞 ${n.likes}，藏 ${n.saves}）`)
      : ['- 暂无历史笔记']),
    '',
  ];
  return lines.join('\n');
}

export async function importShowmeYayou({
  fuxiRoot,
  orgQuery = '亚优',
  baseUrl = DEFAULT_REMOTE_URL,
  sessionFile = DEFAULT_SESSION_FILE,
  fromExport = null,
  xiujianMethodologyDir = '/Users/kun/antigravity/xiujian/data/methodology',
} = {}) {
  let bootstrap = null;
  const perCreatorNotes = new Map();
  const perCreatorCtx = new Map();
  let importMode = 'remote_readonly_get';

  // Optional strictly read-only exact-match enrichment from xiujian bloggers-50 / unified-notes
  let b50Bloggers = [];
  let unifiedNotes = [];
  const b50Path = path.join(xiujianMethodologyDir, 'bloggers-50.json');
  const uNotesPath = path.join(xiujianMethodologyDir, 'unified-notes.json');
  if (fs.existsSync(b50Path)) {
    try { b50Bloggers = JSON.parse(fs.readFileSync(b50Path, 'utf8')).bloggers || []; } catch { /* ignore */ }
  }
  if (fs.existsSync(uNotesPath)) {
    try { unifiedNotes = JSON.parse(fs.readFileSync(uNotesPath, 'utf8')).notes || []; } catch { /* ignore */ }
  }

  if (fromExport) {
    importMode = 'offline_export';
    const exp = JSON.parse(fs.readFileSync(fromExport, 'utf8'));
    bootstrap = exp.bootstrap || exp;
    for (const [cid, data] of Object.entries(exp.recentNotesByCreator || {})) {
      perCreatorNotes.set(cid, data);
    }
    for (const [cid, data] of Object.entries(exp.contextCacheByCreator || {})) {
      perCreatorCtx.set(cid, data);
    }
  } else {
    const token = readCachedToken(sessionFile, baseUrl);
    // Step 1: verify session strictly read-only
    await readonlyGet(baseUrl, '/api/auth/admin-me', token);
    // Step 2: fetch bootstrap strictly read-only
    bootstrap = await readonlyGet(baseUrl, '/api/bootstrap', token);

    const orgs = Array.isArray(bootstrap?.organizations) ? bootstrap.organizations : [];
    const q = orgQuery.toLowerCase();
    const matchedOrgs = orgs.filter((o) =>
      String(o.orgName || '').toLowerCase().includes(q) ||
      String(o.inviteToken || '').toLowerCase().includes(q) ||
      String(o.id || '').toLowerCase() === q
    );
    if (matchedOrgs.length === 0) {
      const names = orgs.map((o) => `${o.orgName} (${o.id})`).join(', ');
      throw new Error(`No org matching "${orgQuery}" found. Available orgs: ${names || 'none'}`);
    }
    const targetOrgIds = new Set(matchedOrgs.map((o) => o.id));
    const creators = (bootstrap?.creators || []).filter((c) => targetOrgIds.has(c.orgId));
    if (creators.length === 0) {
      throw new Error(`Org "${matchedOrgs.map((o) => o.orgName).join(',')}" has 0 creators`);
    }

    // Step 3: per-creator read-only GETs
    for (const c of creators) {
      const rn = await readonlyGet(baseUrl, `/api/admin/creators/${encodeURIComponent(c.id)}/recent-notes?days=90`, token).catch((e) => {
        if (e.status === 401 || e.status === 403) throw e;
        return { ok: false, notes: [], source: 'error', error: e.message };
      });
      const cc = await readonlyGet(baseUrl, `/api/admin/creators/${encodeURIComponent(c.id)}/context-cache`, token).catch((e) => {
        if (e.status === 401 || e.status === 403) throw e;
        return { ok: false, cached: false, entry: null };
      });
      perCreatorNotes.set(c.id, rn);
      perCreatorCtx.set(c.id, cc);
    }
  }

  const orgs = Array.isArray(bootstrap?.organizations) ? bootstrap.organizations : [];
  const q = orgQuery.toLowerCase();
  const matchedOrgs = orgs.filter((o) =>
    String(o.orgName || '').toLowerCase().includes(q) ||
    String(o.inviteToken || '').toLowerCase().includes(q) ||
    String(o.id || '').toLowerCase() === q
  );
  const targetOrgIds = new Set(matchedOrgs.map((o) => o.id));
  const orgById = new Map(matchedOrgs.map((o) => [o.id, o]));
  const creators = (bootstrap?.creators || []).filter((c) => targetOrgIds.has(c.orgId));
  const allPosts = Array.isArray(bootstrap?.xhsPosts) ? bootstrap.xhsPosts : [];
  const allTopics = Array.isArray(bootstrap?.contentTopics) ? bootstrap.contentTopics : [];

  const bloggersDir = path.join(fuxiRoot, 'data/bloggers');
  fs.mkdirSync(bloggersDir, { recursive: true });

  const rosterItems = [];
  for (const c of creators) {
    const rn = perCreatorNotes.get(c.id) || { notes: [], source: 'none' };
    const cc = perCreatorCtx.get(c.id) || { entry: null };
    const cPosts = allPosts.filter((p) => p.creatorId === c.id);
    const cTopics = allTopics.filter((t) => t.creatorId === c.id).slice(0, 30);
    const diagSamples = Array.isArray(c.xhsDiagnosis?.recentNotesSample) ? c.xhsDiagnosis.recentNotesSample : [];

    // Exact match only (xhsUserId or exact nickname) against xiujian methodology pool — never fuzzy-guess identities.
    const cUid = String(c.xhsDiagnosis?.xhsUserId || '').trim();
    const cName = String(c.name || '').trim();
    const b50Match = b50Bloggers.find((b) => (cUid && b.xhsId === cUid) || (cName && b.nickname === cName)) || null;
    const b50Notes = b50Match
      ? unifiedNotes
          .filter((n) => n.authorNickname === b50Match.nickname && n.title)
          .map((n) => ({
            noteId: n.noteId || n.id || '',
            title: n.title,
            type: n.noteType === 'video' ? 'video' : 'normal',
            likes: Number(n.likes || 0),
            collected: Number(n.saves || 0),
            comments: Number(n.comments || 0),
            shares: Number(n.shares || 0),
            descSnippet: String(n.descSnippet || n.body || ''),
            publishDateStr: n.publishDate || n.publishTime || null,
            noteUrl: n.noteUrl || '',
          }))
      : [];

    const mergedNotes = mergeArchivedNotes(rn.notes || [], cPosts, [...diagSamples, ...b50Notes]);
    const likesArr = mergedNotes.map((n) => n.likes).filter((v) => v > 0);
    // Only compute baseline SLR over notes that actually have saves synced (>0), avoiding ShowMe's saves=0 artifact
    const slrArr = mergedNotes.filter((n) => n.saves > 0 && n.likes > 0).map((n) => n.slr).filter((v) => typeof v === 'number' && Number.isFinite(v));
    const medLikes = likesArr.length ? round(median(likesArr), 1) : (b50Match?.medianLikes ?? null);
    const medSlr = b50Match?.medianSLR ?? (slrArr.length ? round(median(slrArr), 3) : null);

    // Attach WCM per note using creator median
    for (const n of mergedNotes) {
      n.wcm = medLikes ? computeWCM(n.likes, medLikes) : null;
    }

    const fmt = detectFormat(c, mergedNotes);
    // Prefer exact-match empirical archetype from bloggers-50 when available, fallback to positioning heuristic
    const archetype = b50Match?.archetype || inferArchetype(c);
    const plan = c.accountPlan && typeof c.accountPlan === 'object' ? c.accountPlan : {};
    const pillars = Array.isArray(plan.contentPillars)
      ? plan.contentPillars.map((p) => (typeof p === 'string' ? p : p?.title || p?.name || '')).filter(Boolean)
      : [];
    const positioning = [
      plan.positioningTitle,
      plan.whatWeBuild,
      c.xhsDiagnosis?.positioning || c.xhsDiagnosis?.summary,
    ]
      .filter(Boolean)
      .map((s) => String(s).trim())
      .join('；')
      .slice(0, 300) || String(c.roleTitle || '护肤博主（待补充定位）');

    const safeId = sanitizeIdSegment(c.id, `blogger_${rosterItems.length + 1}`);
    const bDir = path.join(bloggersDir, safeId);
    fs.mkdirSync(bDir, { recursive: true });

    const sanitizedMemories = Array.isArray(c.memories)
      ? c.memories
          .map((m) => ({
            category: String(m?.category || 'general').trim(),
            content: String(m?.content || '').trim().slice(0, 200),
          }))
          .filter((m) => m.content)
      : [];

    const profile = {
      blogger_id: safeId,
      name: String(c.name || c.xhsHandle || safeId).trim(),
      xhs_handle: String(c.xhsHandle || c.xhsDiagnosis?.nickname || '').trim(),
      org_id: String(c.orgId || ''),
      org_name: String(orgById.get(c.orgId)?.orgName || c.orgName || orgQuery),
      vertical: 'skincare',
      format: fmt.primaryFormat,
      archetype,
      positioning,
      content_pillars: pillars,
      preferred_templates: defaultTemplatesForArchetype(archetype),
      hard_boundaries: extractHardBoundaries(c),
      organic_only: true,
      metrics_baseline: {
        fans: Number(c.xhsFollowers) || Number(c.xhsDiagnosis?.fans) || Number(b50Match?.fans) || null,
        author_median_likes: medLikes,
        baseline_slr: medSlr,
        baseline_pcqi: b50Match?.medianPCQI ?? null,
        total_archived_notes: mergedNotes.length,
        notes_with_saves: mergedNotes.filter((n) => n.saves > 0).length,
        notes_with_comments: mergedNotes.filter((n) => n.top_comments.length > 0).length,
      },
      source_meta: {
        imported_at: new Date().toISOString(),
        import_mode: importMode,
        showme_creator_id: c.id,
        recent_notes_source: rn.source || 'none',
        xiujian_exact_match: b50Match ? { nickname: b50Match.nickname, xhsId: b50Match.xhsId, notes_merged: b50Notes.length } : null,
        has_context_cache: Boolean(cc?.entry),
        context_cache_summary: cc?.entry?.compactContext ? String(cc.entry.compactContext).slice(0, 600) : '',
        role_title: String(c.roleTitle || ''),
        agent_slogan: String(c.agentSlogan || ''),
        account_type: String(c.accountType || ''),
        xhs_account_id: String(c.xhsAccountId || ''),
        xhs_user_id: String(c.xhsDiagnosis?.xhsUserId || ''),
        monitor_keywords: Array.isArray(c.monitorKeywords) ? c.monitorKeywords : [],
        benchmark_accounts: Array.isArray(c.benchmarkAccounts)
          ? c.benchmarkAccounts.map((b) => (typeof b === 'string' ? b : b?.nickname || b?.name || '')).filter(Boolean)
          : [],
        memories: sanitizedMemories,
        past_topic_titles: cTopics.map((t) => String(t.title || t.topicTitle || '')).filter(Boolean),
        format_breakdown: fmt,
      },
    };

    const val = validateBloggerProfile(profile);
    if (!val.ok) {
      throw new Error(`Invalid profile generated for ${safeId}: ${val.errors.join('; ')}`);
    }

    writeJson(path.join(bDir, 'profile.json'), profile);
    writeJson(path.join(bDir, 'history-notes.json'), {
      blogger_id: safeId,
      name: profile.name,
      synced_at: new Date().toISOString(),
      source: rn.source || 'none',
      total_notes: mergedNotes.length,
      notes: mergedNotes,
    });
    fs.writeFileSync(path.join(bDir, 'memory-digest.md'), buildMemoryDigest(profile, mergedNotes), 'utf8');
    const ledgerPath = path.join(bDir, 'feedback-ledger.jsonl');
    if (!fs.existsSync(ledgerPath)) fs.writeFileSync(ledgerPath, '', 'utf8');

    rosterItems.push({
      blogger_id: safeId,
      name: profile.name,
      xhs_handle: profile.xhs_handle,
      org_name: profile.org_name,
      archetype: profile.archetype,
      vertical: profile.vertical,
      format: profile.format,
      organic_only: true,
      active: true,
      fans: profile.metrics_baseline.fans,
      author_median_likes: profile.metrics_baseline.author_median_likes,
      archived_notes: profile.metrics_baseline.total_archived_notes,
      video_ratio: fmt.videoRatio,
    });
  }

  const roster = {
    updatedAt: new Date().toISOString(),
    source: importMode,
    orgQuery,
    matchedOrgs: matchedOrgs.map((o) => ({ id: o.id, orgName: o.orgName, orgType: o.orgType || '' })),
    totalActive: rosterItems.length,
    bloggers: rosterItems,
  };
  writeJson(path.join(bloggersDir, 'roster.json'), roster);
  return roster;
}
