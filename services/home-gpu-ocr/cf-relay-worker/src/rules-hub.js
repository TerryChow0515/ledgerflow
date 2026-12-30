/**
 * 24/7 $0 Cloudflare Worker 社群規則站核心（Durable Object SQLite 儲存 ＋ 嚴格 PII 防火牆）
 * - 純匿名結構：只收商戶識別字、總額詞、排除詞與分類提示；嚴禁任何個資、帳號、電話、電郵、地址或圖片
 * - 人工一鍵審批制：所有用戶投稿先進入 pending_rules，必須經管理員 Bearer Token 批准先會進入公開 /v1/rules/pack
 */

const PII_PLACEHOLDER_RE =
  /\[(?:acct|card|octopus_no|hkid|phone|email|address|name|passport|fps_id)\]/i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const HKID_RE = /\b[A-Z]{1,2}\d{6}\s*\([0-9A]\)/i;
const HK_PHONE_RE = /\b[2-9]\d{3}[\s-]?\d{4}\b/;
const LONG_DIGITS_RE = /\d{5,}/;
const CARD_RE = /(?:\d[\s-]*){13,19}/;
const MASKED_TOKEN_RE = /(?:\*{2,}|[xX]{3,}|-{3,})/;

const MAX_RULES_PER_SUBMIT = 5;
const MAX_PENDING_QUEUE_SIZE = 50;

export function hasSensitivePii(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  return (
    EMAIL_RE.test(raw) ||
    HKID_RE.test(raw) ||
    HK_PHONE_RE.test(raw) ||
    CARD_RE.test(raw) ||
    LONG_DIGITS_RE.test(raw) ||
    MASKED_TOKEN_RE.test(raw) ||
    PII_PLACEHOLDER_RE.test(raw)
  );
}

function cleanText(raw, maxLen) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeKeywordList(rawList, violations, fieldLabel) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const trimmed = cleanText(item, 32);
    if (trimmed.length < 2 || /^\d+$/.test(trimmed)) continue;
    if (hasSensitivePii(trimmed)) {
      violations.push(`${fieldLabel} 包含疑似敏感資料，已攔截`);
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= 8) break;
  }
  return out;
}

function makeBrandSlug(name) {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  if (ascii.length >= 3) return ascii;
  let hash = 2166136261;
  for (let i = 0; i < name.length; i += 1) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `r-${(hash >>> 0).toString(16)}`;
}

export function sanitizeCommunityRuleInput(raw, nowIso = new Date().toISOString()) {
  const violations = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { rule: null, violations: ['規則必須為物件'] };
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) {
    return { rule: null, violations: ['缺少規則名稱 name'] };
  }
  if (hasSensitivePii(raw.name)) {
    return { rule: null, violations: ['規則名稱包含疑似敏感資料，已攔截'] };
  }

  const name = cleanText(raw.name, 48);
  if (name.length < 2) {
    return { rule: null, violations: ['規則名稱至少需 2 個字元'] };
  }

  const brandKeywords = sanitizeKeywordList(raw.brandKeywords, violations, `「${name}」brandKeywords`);
  if (brandKeywords.length === 0) {
    return { rule: null, violations: [...violations, `「${name}」缺少有效 brandKeywords`] };
  }

  const totalLabels = sanitizeKeywordList(raw.totalLabels, violations, `「${name}」totalLabels`);
  const ignoreLabels = sanitizeKeywordList(raw.ignoreLabels, violations, `「${name}」ignoreLabels`);
  const headerSkipKeywords = sanitizeKeywordList(
    raw.headerSkipKeywords,
    violations,
    `「${name}」headerSkipKeywords`,
  );

  let canonicalMerchant = null;
  if (typeof raw.canonicalMerchant === 'string' && raw.canonicalMerchant.trim()) {
    if (hasSensitivePii(raw.canonicalMerchant)) {
      violations.push(`「${name}」canonicalMerchant 包含疑似敏感資料，已忽略`);
    } else {
      canonicalMerchant = cleanText(raw.canonicalMerchant, 40) || null;
    }
  }

  let categoryHint = null;
  if (typeof raw.categoryHint === 'string' && raw.categoryHint.trim()) {
    if (hasSensitivePii(raw.categoryHint)) {
      violations.push(`「${name}」categoryHint 包含疑似敏感資料，已忽略`);
    } else {
      categoryHint = cleanText(raw.categoryHint, 24) || null;
    }
  }

  let accountHint = null;
  if (typeof raw.accountHint === 'string' && raw.accountHint.trim()) {
    if (hasSensitivePii(raw.accountHint)) {
      violations.push(`「${name}」accountHint 包含疑似敏感資料，已忽略`);
    } else {
      accountHint = cleanText(raw.accountHint, 32) || null;
    }
  }

  const decimalMode =
    raw.decimalMode === '1-2' || raw.decimalMode === '2' || raw.decimalMode === 'any'
      ? raw.decimalMode
      : 'any';

  const safeId = `comm-${makeBrandSlug(name)}`;

  return {
    rule: {
      id: safeId,
      name,
      brandKeywords,
      totalLabels,
      ignoreLabels,
      headerSkipKeywords,
      canonicalMerchant,
      categoryHint,
      accountHint,
      decimalMode,
      isMultiRowList: Boolean(raw.isMultiRowList),
      source: 'community',
      hitCount: 0,
      confirmCount: 0,
      updatedAt: nowIso,
    },
    violations,
  };
}

function mergeKeywordArrays(a, b) {
  const seen = new Set();
  const out = [];
  for (const item of [...(a || []), ...(b || [])]) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (clean.length < 2) continue;
    const k = clean.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(clean);
    if (out.length >= 8) break;
  }
  return out;
}

function sharesBrand(a, b) {
  if (a.id === b.id) return true;
  if (a.name.trim().toLowerCase() === b.name.trim().toLowerCase()) return true;
  const setA = new Set((a.brandKeywords || []).map((k) => k.toLowerCase()));
  return (b.brandKeywords || []).some((k) => setA.has(k.toLowerCase()));
}

export function ensureRuleHubTables(sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS approved_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      rule_json TEXT NOT NULL,
      approved_at TEXT NOT NULL
    )
  `);
  sql.exec(`
    CREATE TABLE IF NOT EXISTS pending_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      rule_json TEXT NOT NULL,
      submit_count INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_submitted_at TEXT NOT NULL
    )
  `);
  sql.exec(`
    CREATE TABLE IF NOT EXISTS rate_limits (
      client_hash TEXT PRIMARY KEY,
      window_start_ms INTEGER NOT NULL,
      count INTEGER NOT NULL
    )
  `);
}

export function checkAndIncrementRateLimit(
  sql,
  clientHash,
  nowMs = Date.now(),
  limit = 15,
  windowMs = 3600_000,
) {
  ensureRuleHubTables(sql);
  const rows = sql
    .exec('SELECT window_start_ms, count FROM rate_limits WHERE client_hash = ?', clientHash)
    .toArray();
  const row = rows[0];
  if (!row || nowMs - Number(row.window_start_ms) >= windowMs) {
    sql.exec(
      'INSERT OR REPLACE INTO rate_limits (client_hash, window_start_ms, count) VALUES (?, ?, ?)',
      clientHash,
      nowMs,
      1,
    );
    return { allowed: true, remaining: limit - 1 };
  }
  const curCount = Number(row.count);
  if (curCount >= limit) {
    return { allowed: false, remaining: 0 };
  }
  sql.exec(
    'UPDATE rate_limits SET count = ? WHERE client_hash = ?',
    curCount + 1,
    clientHash,
  );
  return { allowed: true, remaining: Math.max(0, limit - curCount - 1) };
}

export function submitRulesToSql(sql, incomingRules, nowIso = new Date().toISOString()) {
  ensureRuleHubTables(sql);
  const slice = Array.isArray(incomingRules) ? incomingRules.slice(0, MAX_RULES_PER_SUBMIT) : [];
  if (slice.length === 0) {
    return { accepted: 0, merged: 0, skippedApproved: 0, rejected: 0, violations: ['沒有可提交的規則'] };
  }

  const approvedRows = sql.exec('SELECT id, rule_json FROM approved_rules').toArray();
  const approvedList = approvedRows.map((r) => JSON.parse(String(r.rule_json)));

  const pendingRows = sql
    .exec('SELECT id, name, rule_json, submit_count FROM pending_rules')
    .toArray();
  const pendingList = pendingRows.map((r) => ({
    id: String(r.id),
    submitCount: Number(r.submit_count),
    rule: JSON.parse(String(r.rule_json)),
  }));

  let accepted = 0;
  let merged = 0;
  let skippedApproved = 0;
  let rejected = 0;
  const violations = [];

  for (const raw of slice) {
    const { rule, violations: v } = sanitizeCommunityRuleInput(raw, nowIso);
    if (v.length > 0) violations.push(...v);
    if (!rule) {
      rejected += 1;
      continue;
    }

    if (approvedList.some((ex) => sharesBrand(ex, rule))) {
      skippedApproved += 1;
      continue;
    }

    const existingPending = pendingList.find((p) => sharesBrand(p.rule, rule));
    if (existingPending) {
      const mergedRule = {
        ...existingPending.rule,
        brandKeywords: mergeKeywordArrays(existingPending.rule.brandKeywords, rule.brandKeywords),
        totalLabels: mergeKeywordArrays(existingPending.rule.totalLabels, rule.totalLabels),
        ignoreLabels: mergeKeywordArrays(existingPending.rule.ignoreLabels, rule.ignoreLabels),
        headerSkipKeywords: mergeKeywordArrays(
          existingPending.rule.headerSkipKeywords,
          rule.headerSkipKeywords,
        ),
        canonicalMerchant: existingPending.rule.canonicalMerchant ?? rule.canonicalMerchant,
        categoryHint: existingPending.rule.categoryHint ?? rule.categoryHint,
        accountHint: existingPending.rule.accountHint ?? rule.accountHint,
        updatedAt: nowIso,
      };
      const nextCount = existingPending.submitCount + 1;
      sql.exec(
        'UPDATE pending_rules SET rule_json = ?, submit_count = ?, last_submitted_at = ? WHERE id = ?',
        JSON.stringify(mergedRule),
        nextCount,
        nowIso,
        existingPending.id,
      );
      existingPending.rule = mergedRule;
      existingPending.submitCount = nextCount;
      merged += 1;
      continue;
    }

    if (pendingList.length >= MAX_PENDING_QUEUE_SIZE) {
      violations.push('待審核佇列已滿，請管理員先審批部分規則');
      rejected += 1;
      continue;
    }

    sql.exec(
      'INSERT OR REPLACE INTO pending_rules (id, name, rule_json, submit_count, created_at, last_submitted_at) VALUES (?, ?, ?, ?, ?, ?)',
      rule.id,
      rule.name,
      JSON.stringify(rule),
      1,
      nowIso,
      nowIso,
    );
    pendingList.push({ id: rule.id, submitCount: 1, rule });
    accepted += 1;
  }

  return { accepted, merged, skippedApproved, rejected, violations };
}

export function buildApprovedRulePackFromSql(sql) {
  ensureRuleHubTables(sql);
  const rows = sql
    .exec('SELECT rule_json, approved_at FROM approved_rules ORDER BY approved_at DESC')
    .toArray();
  const rules = rows.map((r) => JSON.parse(String(r.rule_json)));
  const latestAt = rows[0] ? String(rows[0].approved_at) : new Date().toISOString();
  return {
    schemaVersion: 1,
    packVersion: `hub-${latestAt.slice(0, 10).replace(/-/g, '.')}-${rules.length}`,
    updatedAt: latestAt,
    maintainer: 'TerryChow0515/ledgerflow',
    rules,
  };
}

export function listQueueFromSql(sql) {
  ensureRuleHubTables(sql);
  const pending = sql
    .exec(
      'SELECT id, name, rule_json, submit_count, created_at, last_submitted_at FROM pending_rules ORDER BY submit_count DESC, last_submitted_at DESC',
    )
    .toArray()
    .map((r) => ({
      id: String(r.id),
      name: String(r.name),
      rule: JSON.parse(String(r.rule_json)),
      submitCount: Number(r.submit_count),
      createdAt: String(r.created_at),
      lastSubmittedAt: String(r.last_submitted_at),
    }));

  const approved = sql
    .exec('SELECT id, name, rule_json, approved_at FROM approved_rules ORDER BY approved_at DESC')
    .toArray()
    .map((r) => ({
      id: String(r.id),
      name: String(r.name),
      rule: JSON.parse(String(r.rule_json)),
      approvedAt: String(r.approved_at),
    }));

  return { pending, approved };
}

export function approvePendingRuleInSql(sql, id, nowIso = new Date().toISOString()) {
  ensureRuleHubTables(sql);
  const rows = sql
    .exec('SELECT id, name, rule_json FROM pending_rules WHERE id = ?', id)
    .toArray();
  const row = rows[0];
  if (!row) return null;
  const parsed = JSON.parse(String(row.rule_json));
  const approvedRule = { ...parsed, source: 'community', updatedAt: nowIso };
  sql.exec(
    'INSERT OR REPLACE INTO approved_rules (id, name, rule_json, approved_at) VALUES (?, ?, ?, ?)',
    String(row.id),
    String(row.name),
    JSON.stringify(approvedRule),
    nowIso,
  );
  sql.exec('DELETE FROM pending_rules WHERE id = ?', id);
  return approvedRule;
}

export function rejectRuleInSql(sql, id, fromApproved = false) {
  ensureRuleHubTables(sql);
  if (fromApproved) {
    sql.exec('DELETE FROM approved_rules WHERE id = ?', id);
  } else {
    sql.exec('DELETE FROM pending_rules WHERE id = ?', id);
  }
  return { ok: true, id, fromApproved: Boolean(fromApproved) };
}
