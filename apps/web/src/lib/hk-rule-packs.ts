import { normalizeMerchantName, type AccountDto } from '@ledgerflow/shared';
import { formatFriendlyErrorMessage } from './error-i18n';
import { loadVault, runVaultTransaction, saveVault } from './local-engine/vault-store';
import { redactPiiText } from './pii-redact';

export interface HkRulePackItem {
  keyword: string;
  categoryHint: string;
  priority?: number;
}

export interface HkRulePack {
  id: string;
  title: string;
  icon: string;
  description: string;
  rules: HkRulePackItem[];
}

export interface ParsedRulePackResult {
  packName: string;
  rules: HkRulePackItem[];
  skippedPiiCount: number;
}

export interface ApplyRulePackResult {
  addedCount: number;
  skippedExistingCount: number;
  unmatchedCategoryCount: number;
}

const PII_TAG_RE = /\[(?:ACCT|CARD|HKID|PHONE|EMAIL|ADDRESS|NAME|PASSPORT|FPS_ID)\]/i;

/**
 * 「學規則唔學數據」：100% 離線內置香港高頻商戶分類規則包，完全不含任何個人財務數據。
 */
export const HK_BUILTIN_RULE_PACKS: ReadonlyArray<HkRulePack> = [
  {
    id: 'hk-dining',
    title: '香港飲食＆外賣包',
    icon: 'dining',
    description: '茶餐廳、快餐、壽司、咖啡及三大外賣平台',
    rules: [
      { keyword: '譚仔', categoryHint: '餐飲' },
      { keyword: '大家樂', categoryHint: '餐飲' },
      { keyword: '大快活', categoryHint: '餐飲' },
      { keyword: '美心', categoryHint: '餐飲' },
      { keyword: '麥當勞', categoryHint: '餐飲' },
      { keyword: '壽司郎', categoryHint: '餐飲' },
      { keyword: '元氣壽司', categoryHint: '餐飲' },
      { keyword: 'Starbucks', categoryHint: '餐飲' },
      { keyword: 'Pacific Coffee', categoryHint: '餐飲' },
      { keyword: 'Keeta', categoryHint: '餐飲' },
      { keyword: 'Foodpanda', categoryHint: '餐飲' },
      { keyword: 'Deliveroo', categoryHint: '餐飲' },
      { keyword: '喜茶', categoryHint: '餐飲' },
      { keyword: '天仁茗茶', categoryHint: '餐飲' },
      { keyword: 'Bakehouse', categoryHint: '餐飲' },
      { keyword: '太興', categoryHint: '餐飲' },
      { keyword: '翠華', categoryHint: '餐飲' },
      { keyword: '薩莉亞', categoryHint: '餐飲' },
    ],
  },
  {
    id: 'hk-retail',
    title: '超市、藥妝＆網購包',
    icon: 'groceries',
    description: '連鎖超市、便利店、藥妝百貨、電器及跨境網購',
    rules: [
      { keyword: '惠康', categoryHint: '日常雜費' },
      { keyword: '百佳', categoryHint: '日常雜費' },
      { keyword: 'Market Place', categoryHint: '日常雜費' },
      { keyword: 'DONKI', categoryHint: '日常雜費' },
      { keyword: '7-Eleven', categoryHint: '日常雜費' },
      { keyword: 'Circle K', categoryHint: '日常雜費' },
      { keyword: '屈臣氏', categoryHint: '日常雜費' },
      { keyword: '萬寧', categoryHint: '日常雜費' },
      { keyword: 'HKTVmall', categoryHint: '日常雜費' },
      { keyword: '一田', categoryHint: '日常雜費' },
      { keyword: 'AEON', categoryHint: '日常雜費' },
      { keyword: 'IKEA', categoryHint: '日常雜費' },
      { keyword: '無印良品', categoryHint: '日常雜費' },
      { keyword: 'UNIQLO', categoryHint: '娛樂購物' },
      { keyword: '淘寶', categoryHint: '娛樂購物' },
      { keyword: '拼多多', categoryHint: '娛樂購物' },
      { keyword: '順豐', categoryHint: '日常雜費' },
      { keyword: '豐澤', categoryHint: '娛樂購物' },
      { keyword: '百老匯', categoryHint: '娛樂購物' },
    ],
  },
  {
    id: 'hk-transport',
    title: '交通、泊車＆出行包',
    icon: 'transport',
    description: '港鐵、巴士、網約車、易通行、油站及航空',
    rules: [
      { keyword: 'MTR', categoryHint: '交通' },
      { keyword: 'KMB', categoryHint: '交通' },
      { keyword: '城巴', categoryHint: '交通' },
      { keyword: 'Uber', categoryHint: '交通' },
      { keyword: 'HKeToll', categoryHint: '交通' },
      { keyword: '易通行', categoryHint: '交通' },
      { keyword: '威信停車場', categoryHint: '交通' },
      { keyword: 'Shell', categoryHint: '交通' },
      { keyword: 'Esso', categoryHint: '交通' },
      { keyword: '國泰航空', categoryHint: '交通' },
      { keyword: 'HK Express', categoryHint: '交通' },
    ],
  },
  {
    id: 'hk-bills',
    title: '水電煤、電訊＆訂閱包',
    icon: 'ewallet',
    description: '公用事業、寬頻手機月費及常用數碼訂閱服務',
    rules: [
      { keyword: 'CLP', categoryHint: '固定訂閱' },
      { keyword: 'HK Electric', categoryHint: '固定訂閱' },
      { keyword: 'Towngas', categoryHint: '固定訂閱' },
      { keyword: '水務署', categoryHint: '固定訂閱' },
      { keyword: 'CSL', categoryHint: '固定訂閱' },
      { keyword: '1010', categoryHint: '固定訂閱' },
      { keyword: 'SmarTone', categoryHint: '固定訂閱' },
      { keyword: '3HK', categoryHint: '固定訂閱' },
      { keyword: 'CMHK', categoryHint: '固定訂閱' },
      { keyword: '自由鳥', categoryHint: '固定訂閱' },
      { keyword: 'SoSIM', categoryHint: '固定訂閱' },
      { keyword: 'HKBN', categoryHint: '固定訂閱' },
      { keyword: 'Netvigator', categoryHint: '固定訂閱' },
      { keyword: 'Netflix', categoryHint: '固定訂閱' },
      { keyword: 'Spotify', categoryHint: '固定訂閱' },
      { keyword: 'YouTube', categoryHint: '固定訂閱' },
      { keyword: 'Disney+', categoryHint: '固定訂閱' },
      { keyword: 'Apple.com/bill', categoryHint: '固定訂閱' },
      { keyword: 'iCloud', categoryHint: '固定訂閱' },
      { keyword: 'Google One', categoryHint: '固定訂閱' },
      { keyword: 'ChatGPT', categoryHint: '固定訂閱' },
    ],
  },
];

const CATEGORY_FALLBACK_GROUPS: ReadonlyArray<string[]> = [
  ['餐飲', '飲食', '食', 'dining', 'food'],
  ['交通', '出行', 'transport', 'travel'],
  ['日常雜費', '日常', '雜費', '超市', 'grocery', 'daily'],
  ['娛樂購物', '娛樂', '購物', 'shopping', 'fun'],
  ['固定訂閱', '固定', '訂閱', '水電', 'bills', 'subscription'],
  ['醫療保健', '醫療', '保健', 'health', 'medical'],
  ['其他支出', '其他', 'other'],
];

function resolveExpenseCategoryId(
  hint: string,
  expenseAccounts: AccountDto[],
): string | null {
  const clean = hint.trim().toLowerCase();
  if (!clean) return null;

  const active = expenseAccounts.filter((a) => a.kind === 'expense' && a.isActive && a.name !== '待分類');
  // 1) 完全同名
  const exact = active.find((a) => a.name.trim().toLowerCase() === clean);
  if (exact) return exact.id;
  // 2) 子字串包含
  const sub = active.find(
    (a) => a.name.toLowerCase().includes(clean) || clean.includes(a.name.toLowerCase()),
  );
  if (sub) return sub.id;
  // 3) 同義分類群組
  for (const grp of CATEGORY_FALLBACK_GROUPS) {
    if (!grp.some((g) => clean.includes(g))) continue;
    const hit = active.find((a) => grp.some((g) => a.name.toLowerCase().includes(g)));
    if (hit) return hit.id;
  }
  return null;
}

function nextRuleId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 解析外部匯入的去敏商戶規則包 JSON：
 * - 格式 A：LedgerFlow 匯出的 DeidentifiedLearningBatchDto（`rules: [{ pattern, expenseCategoryName, canonicalMerchantName }]`）
 * - 格式 B：社群分享規則包（`{ name?, rules: [{ keyword, category | categoryHint, priority? }] }`）
 * 會強制執行 redactPiiText，並丟棄含 PII 佔位符或過短／過長的條目。
 */
export function parseImportedRulePackJson(jsonText: string): ParsedRulePackResult {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(formatFriendlyErrorMessage(err, '規則包 JSON 格式損毀，無法匯入'));
  }

  if (!raw || typeof raw !== 'object') {
    throw new Error('規則包 JSON 內容無效（需為物件格式）');
  }

  const obj = raw as Record<string, unknown>;
  const arr = Array.isArray(obj.rules) ? obj.rules : null;
  if (!arr) {
    throw new Error('規則包缺少 rules 清單欄位');
  }

  const packName =
    typeof obj.name === 'string' && obj.name.trim()
      ? obj.name.trim().slice(0, 60)
      : typeof obj.packName === 'string' && obj.packName.trim()
        ? obj.packName.trim().slice(0, 60)
        : '匯入去敏規則包';

  const parsedRules: HkRulePackItem[] = [];
  let skippedPiiCount = 0;

  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawKw =
      typeof rec.keyword === 'string'
        ? rec.keyword
        : typeof rec.canonicalMerchantName === 'string' && rec.canonicalMerchantName.trim()
          ? rec.canonicalMerchantName
          : typeof rec.pattern === 'string'
            ? rec.pattern
            : '';
    const rawCat =
      typeof rec.categoryHint === 'string'
        ? rec.categoryHint
        : typeof rec.category === 'string'
          ? rec.category
          : typeof rec.expenseCategoryName === 'string'
            ? rec.expenseCategoryName
            : '';

    const cleanKw = rawKw.trim();
    const cleanCat = rawCat.trim();
    if (cleanKw.length < 2 || cleanKw.length > 60 || !cleanCat) continue;

    const redKw = redactPiiText(cleanKw);
    const redCat = redactPiiText(cleanCat);
    if (redKw.redactions > 0 || PII_TAG_RE.test(redKw.text) || redCat.redactions > 0 || PII_TAG_RE.test(redCat.text)) {
      skippedPiiCount += 1;
      continue;
    }

    const priority =
      typeof rec.priority === 'number' && Number.isInteger(rec.priority)
        ? Math.max(1, Math.min(999, rec.priority))
        : undefined;

    parsedRules.push({
      keyword: redKw.text.trim(),
      categoryHint: redCat.text.trim(),
      priority,
    });
  }

  return {
    packName,
    rules: parsedRules,
    skippedPiiCount,
  };
}

/**
 * 單次原子寫入將規則包套用至本機帳本（100% 冪等：已有相同關鍵字即自動略過，絕不覆寫用戶手動規則）。
 */
export async function applyRulePackToVault(
  rules: ReadonlyArray<HkRulePackItem>,
  options?: { priority?: number },
): Promise<ApplyRulePackResult> {
  const defaultPriority = options?.priority ?? 40;

  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const existingKeys = new Set(
      vault.merchantRules.map((r) => normalizeMerchantName(r.keyword)),
    );

    let addedCount = 0;
    let skippedExistingCount = 0;
    let unmatchedCategoryCount = 0;

    for (const item of rules) {
      const kw = item.keyword.trim();
      if (kw.length < 2) continue;
      const normKw = normalizeMerchantName(kw);
      if (!normKw || existingKeys.has(normKw)) {
        skippedExistingCount += 1;
        continue;
      }

      const expenseAccountId = resolveExpenseCategoryId(item.categoryHint, vault.accounts);
      if (!expenseAccountId) {
        unmatchedCategoryCount += 1;
        continue;
      }

      const acc = vault.accounts.find((a) => a.id === expenseAccountId);
      vault.merchantRules.push({
        id: nextRuleId(),
        keyword: kw,
        expenseAccountId,
        expenseAccountName: acc?.name,
        priority: item.priority ?? defaultPriority,
        isActive: true,
      });
      existingKeys.add(normKw);
      addedCount += 1;
    }

    if (addedCount > 0) {
      await saveVault(vault);
    }

    return {
      addedCount,
      skippedExistingCount,
      unmatchedCategoryCount,
    };
  });
}
