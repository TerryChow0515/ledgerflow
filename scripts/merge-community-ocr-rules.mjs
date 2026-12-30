import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PII_PLACEHOLDER_RE =
  /\[(?:acct|card|octopus_no|hkid|phone|email|address|name|passport|fps_id)\]/gi;
const LONG_DIGITS_RE = /\d{5,}/g;
const MASKED_TOKEN_RE = /(?:\*{2,}|[xX]{3,}|-{3,})/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const HKID_RE = /\b[A-Z]{1,2}\d{6}\s*\([0-9A]\)/i;
const HK_PHONE_RE = /\b(?:2|3|4|5|6|7|8|9)\d{3}[\s-]?\d{4}\b/;
const CARD_RE = /(?:\d[\s-]*){13,19}/;
const RESIDUAL_PII_RE =
  /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\b[A-Z]{1,2}\d{6}\s*\([0-9A]\)|\d{5,}|(?:\*{4}|[xX]{4})[-\s]*\d{4})/i;

function hasSensitivePii(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  return (
    EMAIL_RE.test(raw) ||
    HKID_RE.test(raw) ||
    HK_PHONE_RE.test(raw) ||
    CARD_RE.test(raw) ||
    RESIDUAL_PII_RE.test(raw) ||
    PII_PLACEHOLDER_RE.test(raw)
  );
}

function scrubPii(raw, maxLen) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(EMAIL_RE, ' ')
    .replace(HKID_RE, ' ')
    .replace(CARD_RE, ' ')
    .replace(HK_PHONE_RE, ' ')
    .replace(PII_PLACEHOLDER_RE, ' ')
    .replace(LONG_DIGITS_RE, ' ')
    .replace(MASKED_TOKEN_RE, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeKeywordList(rawList, violations, fieldLabel) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    if (hasSensitivePii(item)) {
      violations.push(`${fieldLabel} 包含疑似敏感資料，已攔截`);
      continue;
    }
    const cleaned = scrubPii(item, 32);
    if (cleaned.length < 2 || /^\d+$/.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 8) break;
  }
  return out;
}

export function extractRulePackFromMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) {
    throw new Error('Issue 內容為空，找不到 JSON 規則區塊');
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(markdown);
  const candidate = fenced ? fenced[1].trim() : markdown.trim();
  const parsed = JSON.parse(candidate);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.rules)) {
    return parsed.rules;
  }
  throw new Error('JSON 格式無效：必須為 rules 陣列或含 rules 欄位的物件');
}

export function sanitizeAndValidateCommunityRule(raw) {
  const violations = [];
  if (!raw || typeof raw !== 'object') {
    return { rule: null, violations: ['規則必須為物件'] };
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) {
    return { rule: null, violations: ['缺少規則名稱 name'] };
  }
  if (hasSensitivePii(raw.name)) {
    return { rule: null, violations: ['規則名稱包含疑似敏感資料，已攔截'] };
  }

  const name = scrubPii(raw.name, 48);
  if (name.length < 2) {
    return { rule: null, violations: ['規則名稱過短（至少 2 字）'] };
  }

  const brandKeywords = sanitizeKeywordList(raw.brandKeywords, violations, `「${name}」brandKeywords`);
  if (brandKeywords.length === 0) {
    return { rule: null, violations: [...violations, `「${name}」缺少有效的 brandKeywords`] };
  }

  const totalLabels = sanitizeKeywordList(raw.totalLabels, violations, `「${name}」totalLabels`);
  const ignoreLabels = sanitizeKeywordList(raw.ignoreLabels, violations, `「${name}」ignoreLabels`);
  const headerSkipKeywords = sanitizeKeywordList(
    raw.headerSkipKeywords,
    violations,
    `「${name}」headerSkipKeywords`,
  );

  const canonicalMerchant =
    typeof raw.canonicalMerchant === 'string' && raw.canonicalMerchant.trim() && !hasSensitivePii(raw.canonicalMerchant)
      ? scrubPii(raw.canonicalMerchant, 40) || null
      : null;
  const categoryHint =
    typeof raw.categoryHint === 'string' && raw.categoryHint.trim() && !hasSensitivePii(raw.categoryHint)
      ? scrubPii(raw.categoryHint, 24) || null
      : null;
  const accountHint =
    typeof raw.accountHint === 'string' && raw.accountHint.trim() && !hasSensitivePii(raw.accountHint)
      ? scrubPii(raw.accountHint, 32) || null
      : null;

  const decimalMode =
    raw.decimalMode === '1-2' || raw.decimalMode === '2' || raw.decimalMode === 'any'
      ? raw.decimalMode
      : 'any';

  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  const safeId =
    typeof raw.id === 'string' && /^comm-[a-zA-Z0-9_-]{3,56}$/.test(raw.id.trim())
      ? raw.id.trim()
      : `comm-${slug || 'rule'}-${Date.now().toString(36).slice(-4)}`;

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
      updatedAt: new Date().toISOString(),
    },
    violations,
  };
}

function mergeKeywords(a, b) {
  const seen = new Set();
  const out = [];
  for (const item of [...(a ?? []), ...(b ?? [])]) {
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
  const setA = new Set((a.brandKeywords ?? []).map((k) => k.toLowerCase()));
  return (b.brandKeywords ?? []).some((k) => setA.has(k.toLowerCase()));
}

function bumpPackVersion(prevVersion, nowDate) {
  const dayPrefix = nowDate.toISOString().slice(0, 10).replace(/-/g, '.');
  const m = /^(\d{4}\.\d{2}\.\d{2})-v(\d+)$/.exec(String(prevVersion ?? ''));
  if (m && m[1] === dayPrefix) {
    return `${dayPrefix}-v${Number(m[2]) + 1}`;
  }
  return `${dayPrefix}-v1`;
}

export function mergeCommunityRulePack(existingPack, incomingRules, nowDate = new Date()) {
  const nextRules = Array.isArray(existingPack?.rules)
    ? existingPack.rules.map((r) => ({ ...r }))
    : [];
  const allViolations = [];
  let added = 0;
  let updated = 0;
  let rejected = 0;

  for (const raw of incomingRules) {
    const { rule, violations } = sanitizeAndValidateCommunityRule(raw);
    if (violations.length > 0) allViolations.push(...violations);
    if (!rule) {
      rejected += 1;
      continue;
    }
    const idx = nextRules.findIndex((r) => sharesBrand(r, rule));
    if (idx < 0) {
      nextRules.push(rule);
      added += 1;
    } else {
      const ex = nextRules[idx];
      nextRules[idx] = {
        ...ex,
        brandKeywords: mergeKeywords(ex.brandKeywords, rule.brandKeywords),
        totalLabels: mergeKeywords(ex.totalLabels, rule.totalLabels),
        ignoreLabels: mergeKeywords(ex.ignoreLabels, rule.ignoreLabels),
        headerSkipKeywords: mergeKeywords(ex.headerSkipKeywords, rule.headerSkipKeywords),
        canonicalMerchant: ex.canonicalMerchant ?? rule.canonicalMerchant,
        categoryHint: ex.categoryHint ?? rule.categoryHint,
        accountHint: ex.accountHint ?? rule.accountHint,
        decimalMode: ex.decimalMode !== 'any' ? ex.decimalMode : rule.decimalMode,
        isMultiRowList: Boolean(ex.isMultiRowList || rule.isMultiRowList),
        source: 'community',
        updatedAt: nowDate.toISOString(),
      };
      updated += 1;
    }
  }

  const changed = added > 0 || updated > 0;
  const packVersion = changed
    ? bumpPackVersion(existingPack?.packVersion, nowDate)
    : existingPack?.packVersion ?? bumpPackVersion('', nowDate);

  return {
    ok: rejected === 0 && changed,
    added,
    updated,
    rejected,
    violations: allViolations,
    packVersion,
    pack: {
      schemaVersion: 1,
      packVersion,
      updatedAt: changed ? nowDate.toISOString() : (existingPack?.updatedAt ?? nowDate.toISOString()),
      maintainer: existingPack?.maintainer ?? 'TerryChow0515/ledgerflow',
      ...(existingPack?.globalHints ? { globalHints: existingPack.globalHints } : {}),
      rules: nextRules,
    },
  };
}

function runCli() {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
  };
  const bodyFile = getArg('--issue-body-file');
  const packPath = resolve(getArg('--pack') ?? 'apps/web/public/community-ocr-rules.json');
  const shouldWrite = args.includes('--write');

  if (!bodyFile) {
    console.error('Usage: node scripts/merge-community-ocr-rules.mjs --issue-body-file <file> [--pack <json>] [--write]');
    process.exit(1);
  }

  const markdown = readFileSync(resolve(bodyFile), 'utf8');
  const existingPack = JSON.parse(readFileSync(packPath, 'utf8'));
  const incomingRules = extractRulePackFromMarkdown(markdown);
  const result = mergeCommunityRulePack(existingPack, incomingRules);

  if (shouldWrite && (result.added > 0 || result.updated > 0)) {
    writeFileSync(packPath, `${JSON.stringify(result.pack, null, 2)}\n`, 'utf8');
  }

  console.log(
    JSON.stringify({
      ok: result.ok,
      added: result.added,
      updated: result.updated,
      rejected: result.rejected,
      violations: result.violations,
      packVersion: result.packVersion,
    }),
  );

  if (!result.ok && result.added === 0 && result.updated === 0) {
    process.exit(2);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runCli();
  } catch (err) {
    console.log(
      JSON.stringify({
        ok: false,
        added: 0,
        updated: 0,
        rejected: 1,
        violations: [err instanceof Error ? err.message : String(err)],
        packVersion: null,
      }),
    );
    process.exit(2);
  }
}
