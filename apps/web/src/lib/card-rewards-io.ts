import type { AccountDto } from '@ledgerflow/shared';
import type { CreditCardRewardConfig, LedgerVaultData } from './local-engine/vault-store';

export const CARD_REWARDS_EXPORT_FORMAT = 'ledgerflow-card-rewards';

const MAX_CARDS = 100;
const MAX_CATEGORIES_PER_CARD = 100;
const MAX_RATE_BPS = 5000;
const MAX_CAP_CENTS = 100_000_000_000;

export interface CardRewardsExportCard {
  cardId: string;
  cardName: string;
  presetId?: string;
  baseRateBps: number;
  /** 以分類名稱為鍵，跨帳本／裝置匯入時以名稱配對 */
  categoryRatesBps: Record<string, number>;
  monthlyRewardCapCents: number | null;
  note: string | null;
}

export interface CardRewardsExportFile {
  format: typeof CARD_REWARDS_EXPORT_FORMAT;
  version: 1;
  exportedAt: string;
  cards: CardRewardsExportCard[];
}

export interface CardRewardsImportItem {
  cardName: string;
  /** 配對到的信用卡帳戶；null 代表此帳本找不到對應信用卡，將略過 */
  matchedAccountId: string | null;
  matchedBy: 'id' | 'name' | null;
  config: CreditCardRewardConfig;
  matchedCategoryCount: number;
  droppedCategories: string[];
}

export interface CardRewardsImportPlan {
  items: CardRewardsImportItem[];
  applicableCount: number;
  skippedCount: number;
}

function isActiveCreditCard(a: AccountDto): boolean {
  return a.kind === 'liability' && a.isActive;
}

export function buildCardRewardsExport(vault: LedgerVaultData, now = new Date()): CardRewardsExportFile {
  const accountsById = new Map(vault.accounts.map((a) => [a.id, a]));
  const cards: CardRewardsExportCard[] = [];
  for (const [accountId, cfg] of Object.entries(vault.cardRewardRules ?? {})) {
    const card = accountsById.get(accountId);
    if (!card || card.kind !== 'liability') continue;
    const categoryRatesBps: Record<string, number> = {};
    for (const [catId, bps] of Object.entries(cfg.categoryRatesBps ?? {})) {
      const cat = accountsById.get(catId);
      if (cat && cat.kind === 'expense') categoryRatesBps[cat.name] = bps;
    }
    cards.push({
      cardId: card.id,
      cardName: card.name,
      presetId: cfg.presetId,
      baseRateBps: cfg.baseRateBps,
      categoryRatesBps,
      monthlyRewardCapCents: cfg.monthlyRewardCapCents ?? null,
      note: cfg.note ?? null,
    });
  }
  return { format: CARD_REWARDS_EXPORT_FORMAT, version: 1, exportedAt: now.toISOString(), cards };
}

function fail(message: string): never {
  throw new Error(`回贈規則檔案無效：${message}`);
}

function parseRateBps(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_RATE_BPS) {
    fail(`${label} 必須為 0 至 ${MAX_RATE_BPS} 的整數基點`);
  }
  return value;
}

/** 解析並驗證匯入檔案；格式不符一律拋錯，不做任何寫入 */
export function parseCardRewardsExport(raw: unknown): CardRewardsExportFile {
  if (!raw || typeof raw !== 'object') fail('不是有效的 JSON 物件');
  const obj = raw as Record<string, unknown>;
  if (obj.format !== CARD_REWARDS_EXPORT_FORMAT) fail('不是智帳通信用卡回贈規則檔案');
  if (obj.version !== 1) fail('不支援的版本');
  if (!Array.isArray(obj.cards)) fail('缺少 cards 列表');
  if (obj.cards.length > MAX_CARDS) fail(`最多只可匯入 ${MAX_CARDS} 張信用卡`);

  const cards: CardRewardsExportCard[] = obj.cards.map((item, i) => {
    if (!item || typeof item !== 'object') fail(`第 ${i + 1} 張卡格式錯誤`);
    const c = item as Record<string, unknown>;
    if (typeof c.cardName !== 'string' || !c.cardName.trim() || c.cardName.length > 100) {
      fail(`第 ${i + 1} 張卡缺少有效卡名`);
    }
    const label = `「${c.cardName}」`;
    const rates: Record<string, number> = {};
    const rawRates = c.categoryRatesBps ?? {};
    if (typeof rawRates !== 'object' || rawRates === null || Array.isArray(rawRates)) {
      fail(`${label} 的分類回贈率格式錯誤`);
    }
    const entries = Object.entries(rawRates as Record<string, unknown>);
    if (entries.length > MAX_CATEGORIES_PER_CARD) fail(`${label} 的分類過多`);
    for (const [name, bps] of entries) {
      if (!name.trim() || name.length > 100 || name === '__proto__') fail(`${label} 含有無效分類名稱`);
      rates[name] = parseRateBps(bps, `${label} 分類「${name}」回贈率`);
    }
    const cap = c.monthlyRewardCapCents ?? null;
    if (cap !== null && (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 0 || cap > MAX_CAP_CENTS)) {
      fail(`${label} 的每月回贈上限無效`);
    }
    if (c.note !== undefined && c.note !== null && (typeof c.note !== 'string' || c.note.length > 500)) {
      fail(`${label} 的備註無效`);
    }
    if (c.presetId !== undefined && (typeof c.presetId !== 'string' || c.presetId.length > 100)) {
      fail(`${label} 的範本編號無效`);
    }
    return {
      cardId: typeof c.cardId === 'string' ? c.cardId : '',
      cardName: c.cardName.trim(),
      presetId: typeof c.presetId === 'string' ? c.presetId : undefined,
      baseRateBps: parseRateBps(c.baseRateBps, `${label} 基本回贈率`),
      categoryRatesBps: rates,
      monthlyRewardCapCents: cap,
      note: typeof c.note === 'string' ? c.note : null,
    };
  });

  return {
    format: CARD_REWARDS_EXPORT_FORMAT,
    version: 1,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : '',
    cards,
  };
}

/** 以卡 ID（同一帳本還原）或卡名（跨帳本／裝置）配對信用卡，分類一律以名稱配對 */
export function planCardRewardsImport(
  vault: LedgerVaultData,
  file: CardRewardsExportFile,
): CardRewardsImportPlan {
  const cards = vault.accounts.filter(isActiveCreditCard);
  const categoriesByName = new Map(
    vault.accounts.filter((a) => a.kind === 'expense' && a.isActive).map((a) => [a.name, a.id]),
  );
  const usedAccountIds = new Set<string>();

  const items: CardRewardsImportItem[] = file.cards.map((entry) => {
    let match = entry.cardId ? cards.find((c) => c.id === entry.cardId) : undefined;
    let matchedBy: 'id' | 'name' | null = match ? 'id' : null;
    if (!match) {
      const wanted = entry.cardName.trim().toLowerCase();
      match = cards.find((c) => c.name.trim().toLowerCase() === wanted && !usedAccountIds.has(c.id));
      matchedBy = match ? 'name' : null;
    }
    if (match && usedAccountIds.has(match.id)) {
      match = undefined;
      matchedBy = null;
    }
    if (match) usedAccountIds.add(match.id);

    const categoryRatesBps: Record<string, number> = {};
    const dropped: string[] = [];
    for (const [name, bps] of Object.entries(entry.categoryRatesBps)) {
      const catId = categoriesByName.get(name);
      if (catId) categoryRatesBps[catId] = bps;
      else dropped.push(name);
    }

    return {
      cardName: entry.cardName,
      matchedAccountId: match?.id ?? null,
      matchedBy,
      config: {
        presetId: entry.presetId,
        baseRateBps: entry.baseRateBps,
        categoryRatesBps,
        monthlyRewardCapCents: entry.monthlyRewardCapCents,
        note: entry.note,
      },
      matchedCategoryCount: Object.keys(categoryRatesBps).length,
      droppedCategories: dropped,
    };
  });

  const applicableCount = items.filter((i) => i.matchedAccountId !== null).length;
  return { items, applicableCount, skippedCount: items.length - applicableCount };
}
