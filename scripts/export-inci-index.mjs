/**
 * Export a compact, read-only `data/reference/inci-index.json` from local INCI Lens
 * (`/Users/kun/antigravity/inci-lens/data/unified/*`) so `volc-server` can run
 * offline ingredient/conflict/regulatory checks for the v5 "light dry-goods bridge tier".
 *
 * Usage:
 *   node scripts/export-inci-index.mjs [--inci-dir /path/to/inci-lens] [--out data/reference/inci-index.json]
 */

import fs from 'node:fs';
import path from 'node:path';

const FUXI_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) out[k] = true;
      else { out[k] = next; i++; }
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const inciDir = String(args['inci-dir'] || process.env.INCI_LENS_DIR || '/Users/kun/antigravity/inci-lens');
const unifiedDir = path.join(inciDir, 'data/unified');
const outPath = path.resolve(String(args.out || path.join(FUXI_ROOT, 'data/reference/inci-index.json')));

const ingredientsPath = path.join(unifiedDir, 'ingredients.json');
const compatPath = path.join(unifiedDir, 'compatibility_rules.json');
const cosingPath = path.join(unifiedDir, 'cosing_regulatory.json');

if (!fs.existsSync(ingredientsPath)) {
  console.error(`ERROR: Missing INCI Lens file: ${ingredientsPath}`);
  process.exit(1);
}

const rawIngredients = JSON.parse(fs.readFileSync(ingredientsPath, 'utf8'));
const rawCompat = fs.existsSync(compatPath) ? JSON.parse(fs.readFileSync(compatPath, 'utf8')) : { rules: [], groups: {}, disclaimer: '' };
const rawCosing = fs.existsSync(cosingPath) ? JSON.parse(fs.readFileSync(cosingPath, 'utf8')) : { snapshot_note: 'CosIng 2016 snapshot' };

// Keep compact high-signal fields for every skincare ingredient with zh_names, risk/safety ratings, flags, or cosing_regulatory
const items = [];
for (const it of rawIngredients.items || []) {
  const hasSafety = it.comedogenic_rating !== null && it.comedogenic_rating !== undefined
    || Boolean(it.irritancy)
    || Boolean(it.pregnancy_safe)
    || (Array.isArray(it.flags) && it.flags.length > 0)
    || (Array.isArray(it.cosing_regulatory) && it.cosing_regulatory.length > 0)
    || (Array.isArray(it.zh_names) && it.zh_names.length > 0)
    || Boolean(it.summary);
  if (!hasSafety) continue;

  items.push({
    id: it.id,
    inci_name: it.inci_name,
    zh_names: (it.zh_names || []).slice(0, 6),
    also_known_as: (it.also_known_as || []).slice(0, 4),
    categories: (it.categories || []).slice(0, 4),
    summary: String(it.summary || '').slice(0, 180),
    comedogenic_rating: it.comedogenic_rating ?? null,
    irritancy: it.irritancy || null,
    pregnancy_safe: it.pregnancy_safe || null,
    typical_concentration: it.typical_concentration || null,
    time_of_use: it.time_of_use || null,
    evidence_level: it.evidence_level || null,
    flags_zh: (it.flags_zh || []).slice(0, 6),
    pairs_well_with: (it.pairs_well_with || []).slice(0, 5),
    avoid_with: (it.avoid_with || []).slice(0, 5),
    cosing_regulatory: (it.cosing_regulatory || []).slice(0, 4),
  });
}

const payload = {
  schema_version: '1.0',
  exported_at: new Date().toISOString(),
  source: 'inci-lens',
  snapshot_disclaimer: `${rawCosing.snapshot_note || 'OpenBeautyFacts CosIng CSV is a 2016 snapshot.'} 发布前涉及现行禁用/限用结论须复核最新 EU CosIng 及中国《已使用化妆品原料目录》。`,
  item_count: items.length,
  zh_aliases: rawIngredients.zh_aliases || {},
  aliases: rawIngredients.aliases || {},
  compat_disclaimer: rawCompat.disclaimer || 'Educational reference only, not medical advice.',
  compat_groups: rawCompat.groups || {},
  compat_rules: rawCompat.rules || [],
  items,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(payload) + '\n', 'utf8');
const stat = fs.statSync(outPath);
console.log(JSON.stringify({ ok: true, outPath, bytes: stat.size, item_count: items.length, zh_aliases: Object.keys(payload.zh_aliases).length, compat_rules: payload.compat_rules.length }, null, 2));
