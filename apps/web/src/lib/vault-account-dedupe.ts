import type { AccountDto } from '@ledgerflow/shared';
import {
  loadVault,
  recomputeAllAccountBalances,
  runVaultTransaction,
  saveVault,
  type LedgerVaultData,
} from './local-engine/vault-store';

export interface DuplicateAccountGroup {
  key: string;
  name: string;
  kind: AccountDto['kind'];
  accounts: AccountDto[];
}

export function getAccountSemanticKey(acc: Pick<AccountDto, 'kind' | 'subType' | 'currency' | 'name'>): string {
  return `${acc.kind}|${acc.subType}|${(acc.currency || 'HKD').toUpperCase()}|${acc.name.trim().toLowerCase()}`;
}

/**
 * 找出帳本內所有同名、同類型、同幣種的重複帳戶群組（例如跨裝置同步產生的多個「銀行戶口」「信用卡」「八達通」）。
 */
export function findDuplicateAccountGroups(accounts: AccountDto[]): DuplicateAccountGroup[] {
  const buckets = new Map<string, AccountDto[]>();
  for (const acc of accounts) {
    if (!acc.isActive) continue;
    const key = getAccountSemanticKey(acc);
    const list = buckets.get(key) ?? [];
    list.push(acc);
    buckets.set(key, list);
  }
  const groups: DuplicateAccountGroup[] = [];
  for (const [key, list] of buckets.entries()) {
    if (list.length >= 2) {
      groups.push({
        key,
        name: list[0]!.name,
        kind: list[0]!.kind,
        accounts: list,
      });
    }
  }
  return groups;
}

/**
 * 將帳本內指定之帳戶 ID 映射表（oldId -> canonicalId）無損重寫至所有分錄、信封、規則、範本、分期與元資料，
 * 並移除重複帳戶與重複信封，最後重算全部帳戶餘額以維持 100% 複式借貸平衡。
 */
export function remapAndDeduplicateVaultAccountsInPlace(
  vault: LedgerVaultData,
  explicitIdMap?: Map<string, string>,
): { mergedAccountsCount: number; remappedLinesCount: number } {
  const idMap = new Map<string, string>(explicitIdMap ?? []);

  // 統計每個帳戶被引用的分錄行數，決定哪一個為主帳戶（優先保留有交易紀錄、有餘額或最早建立者）
  const lineUsageCount = new Map<string, number>();
  for (const entry of vault.entries) {
    for (const line of entry.lines) {
      lineUsageCount.set(line.accountId, (lineUsageCount.get(line.accountId) ?? 0) + 1);
    }
  }

  const byKey = new Map<string, AccountDto[]>();
  for (const acc of vault.accounts) {
    if (!acc.isActive) continue;
    const key = getAccountSemanticKey(acc);
    const list = byKey.get(key) ?? [];
    list.push(acc);
    byKey.set(key, list);
  }

  const canonicalNameById = new Map<string, string>();
  for (const acc of vault.accounts) {
    canonicalNameById.set(acc.id, acc.name);
  }

  const removedIds = new Set<string>();
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    const sorted = list.slice().sort((a, b) => {
      const usageDiff = (lineUsageCount.get(b.id) ?? 0) - (lineUsageCount.get(a.id) ?? 0);
      if (usageDiff !== 0) return usageDiff;
      const balDiff = Math.abs(b.balanceCents) - Math.abs(a.balanceCents);
      if (balDiff !== 0) return balDiff;
      return a.createdAt.localeCompare(b.createdAt);
    });
    const canonical = sorted[0]!;
    for (let i = 1; i < sorted.length; i += 1) {
      const dup = sorted[i]!;
      idMap.set(dup.id, canonical.id);
      removedIds.add(dup.id);
      // 若主帳戶缺結單日／還款日但副本有，補齊到主帳戶
      if (canonical.statementDay == null && dup.statementDay != null) {
        canonical.statementDay = dup.statementDay;
      }
      if (canonical.paymentDueDay == null && dup.paymentDueDay != null) {
        canonical.paymentDueDay = dup.paymentDueDay;
      }
    }
  }

  if (idMap.size === 0) {
    return { mergedAccountsCount: 0, remappedLinesCount: 0 };
  }

  const resolveId = (id: string): string => {
    let cur = id;
    const seen = new Set<string>();
    while (idMap.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = idMap.get(cur)!;
    }
    return cur;
  };

  let remappedLinesCount = 0;

  // 1. 重寫所有交易分錄與垃圾桶分錄
  for (const entry of vault.entries) {
    for (const line of entry.lines) {
      const nextId = resolveId(line.accountId);
      if (nextId !== line.accountId) {
        line.accountId = nextId;
        const cname = canonicalNameById.get(nextId);
        if (cname) line.accountName = cname;
        remappedLinesCount += 1;
      }
    }
  }
  for (const trashed of vault.trashedEntries ?? []) {
    for (const line of trashed.entry.lines) {
      const nextId = resolveId(line.accountId);
      if (nextId !== line.accountId) {
        line.accountId = nextId;
        const cname = canonicalNameById.get(nextId);
        if (cname) line.accountName = cname;
      }
    }
  }

  // 2. 重寫並去重預算信封（同一 expenseAccountId + monthKey 保留預算額度較高者）
  const envMap = new Map<string, LedgerVaultData['envelopes'][number]>();
  for (const env of vault.envelopes) {
    const nextExpId = resolveId(env.expenseAccountId);
    const updated = {
      ...env,
      expenseAccountId: nextExpId,
    };
    const key = `${updated.expenseAccountId}|${updated.monthKey}`;
    const prev = envMap.get(key);
    if (!prev || updated.allocatedCents > prev.allocatedCents) {
      envMap.set(key, updated);
    }
  }
  vault.envelopes = Array.from(envMap.values());

  // 3. 重寫商戶規則、固定訂閱、快捷範本、分期計劃
  for (const rule of vault.merchantRules) {
    rule.expenseAccountId = resolveId(rule.expenseAccountId);
  }
  for (const rec of vault.recurringRules) {
    if (rec.accountId) rec.accountId = resolveId(rec.accountId);
    if (rec.expenseAccountId) rec.expenseAccountId = resolveId(rec.expenseAccountId);
  }
  for (const tpl of vault.quickTemplates) {
    if (tpl.accountId) tpl.accountId = resolveId(tpl.accountId);
    if (tpl.counterAccountId) tpl.counterAccountId = resolveId(tpl.counterAccountId);
    if (tpl.expenseAccountId) tpl.expenseAccountId = resolveId(tpl.expenseAccountId);
  }
  for (const plan of vault.installmentPlans ?? []) {
    plan.accountId = resolveId(plan.accountId);
    if (plan.expenseAccountId) plan.expenseAccountId = resolveId(plan.expenseAccountId);
  }

  // 4. 合併 cardRewardRules / assetMeta
  if (vault.cardRewardRules) {
    const nextRewards: typeof vault.cardRewardRules = {};
    for (const [accId, rule] of Object.entries(vault.cardRewardRules)) {
      const targetId = resolveId(accId);
      if (!nextRewards[targetId]) {
        nextRewards[targetId] = rule;
      }
    }
    vault.cardRewardRules = nextRewards;
  }
  if (vault.assetMeta) {
    const nextMeta: typeof vault.assetMeta = {};
    for (const [accId, meta] of Object.entries(vault.assetMeta)) {
      const targetId = resolveId(accId);
      if (!nextMeta[targetId]) {
        nextMeta[targetId] = meta;
      }
    }
    vault.assetMeta = nextMeta;
  }
  if (vault.balanceAnchors) {
    const nextAnchors: typeof vault.balanceAnchors = {};
    for (const [accId, anchor] of Object.entries(vault.balanceAnchors)) {
      const targetId = resolveId(accId);
      const prev = nextAnchors[targetId];
      if (!prev || anchor.anchorAt > prev.anchorAt) {
        nextAnchors[targetId] = { ...anchor, accountId: targetId };
      }
    }
    vault.balanceAnchors = nextAnchors;
  }

  // 5. 移除重複帳戶並重算所有餘額
  const beforeLen = vault.accounts.length;
  vault.accounts = vault.accounts.filter((a) => !removedIds.has(a.id));
  recomputeAllAccountBalances(vault);

  return {
    mergedAccountsCount: beforeLen - vault.accounts.length,
    remappedLinesCount,
  };
}

/**
 * 一鍵無損合併本機帳本內所有同名同類重複帳戶並持久化。
 */
export async function localDeduplicateAccounts(): Promise<{
  mergedAccountsCount: number;
  remappedLinesCount: number;
}> {
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const res = remapAndDeduplicateVaultAccountsInPlace(vault);
    if (res.mergedAccountsCount > 0) {
      await saveVault(vault);
    }
    return res;
  });
}
