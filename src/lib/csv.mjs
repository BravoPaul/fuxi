import fs from 'node:fs';
import path from 'node:path';

/**
 * Parse RFC-4180 CSV (supports UTF-8 BOM, quoted fields, embedded newlines, CRLF).
 * Returns { headers, rows } where rows is an array of plain objects keyed by header.
 */
export function parseCSV(text) {
  const clean = String(text ?? '').replace(/^\uFEFF/, '');
  const matrix = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (c === '"' && next === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        inQuotes = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field.replace(/\r$/, ''));
      matrix.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.replace(/\r$/, ''));
    matrix.push(row);
  }
  if (matrix.length === 0) return { headers: [], rows: [] };
  const headers = matrix.shift().map((h) => h.trim());
  const rows = matrix
    .filter((r) => r.some((cell) => String(cell ?? '').trim() !== ''))
    .map((r) => {
      const obj = {};
      for (let i = 0; i < headers.length; i++) {
        obj[headers[i]] = String(r[i] ?? '').trim();
      }
      return obj;
    });
  return { headers, rows };
}

export function csvCell(value) {
  if (value === null || value === undefined) return '';
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function writeCsv(filePath, headers, rows) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lines = [
    headers.join(','),
    ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(',')),
  ];
  fs.writeFileSync(filePath, '\uFEFF' + lines.join('\n') + '\n', 'utf8');
}

export function parseNum(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).replace(/,/g, '').trim();
  if (!s || s === '--' || s === '-' || s === 'null' || s === 'undefined') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function parseCnNum(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).replace(/,/g, '').replace(/\+/g, '').trim();
  if (!s || s === '--') return null;
  const m = s.match(/^(-?[\d.]+)\s*([wW万])?$/);
  if (!m) return null;
  const num = parseFloat(m[1]) * (m[2] ? 10000 : 1);
  return Number.isFinite(num) ? Math.round(num) : null;
}

export function parsePct(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).replace(/\+/g, '').replace(/%/g, '').trim();
  if (!s) return null;
  const v = parseFloat(s);
  return Number.isFinite(v) ? v : null;
}

export function readJson(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}
