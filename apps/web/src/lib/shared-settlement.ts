import { formatHkd, getHkDateKey, type JournalEntryDto } from '@ledgerflow/shared';

export type SharedPayer = 'A' | 'B';

export interface SharedSettlementInput {
  entries: JournalEntryDto[];
  partnerAName: string;
  partnerBName: string;
  /** 成員 A 承擔比例（0–100，例如 50 代表 50/50，60 代表 A 承擔 60%、B 承擔 40%） */
  ratioAPercent: number;
  /** 每筆交易由哪一方先墊支（未指定預設為 'A'） */
  payerByEntryId: Record<string, SharedPayer>;
  /** 可選標籤篩選（例如 '日本旅行'、'家用'） */
  tagFilter?: string;
  /** 可選日期區間（HK 'YYYY-MM-DD'） */
  dateFrom?: string;
  dateTo?: string;
  /** 報告標題（例：帳本名稱或週期標籤） */
  scopeTitle?: string;
}

export interface SharedSettlementLine {
  entryId: string;
  dateKey: string;
  merchantName: string;
  categoryName: string;
  signedAmountCents: number; // expense > 0, refund < 0
  payer: SharedPayer;
}

export interface SharedSettlementResult {
  partnerAName: string;
  partnerBName: string;
  ratioAPercent: number;
  ratioBPercent: number;
  totalNetExpenseCents: number;
  partnerAPaidCents: number;
  partnerBPaidCents: number;
  partnerAShareCents: number;
  partnerBShareCents: number;
  /** 正數代表 B 應轉帳給 A；負數代表 A 應轉帳給 B；0 代表已平帳 */
  netTransferBToACents: number;
  transferInstruction: string;
  lines: SharedSettlementLine[];
  shareText: string;
}

/**
 * 情侶／家庭月結對數計算器（純港幣整數分計算，零浮點偏差）：
 * 支援自訂分攤比例（50/50、60/40、70/30 等）、按 #標籤 或週期篩選、自動扣除退款並產生 WhatsApp 分享文字。
 */
export function computeSharedSettlement(input: SharedSettlementInput): SharedSettlementResult {
  const partnerAName = input.partnerAName.trim() || '我';
  const partnerBName = input.partnerBName.trim() || '另一半';
  const ratioAPercent = Math.max(0, Math.min(100, Math.round(input.ratioAPercent)));
  const ratioBPercent = 100 - ratioAPercent;
  const tagLower = input.tagFilter?.trim().toLowerCase() ?? '';

  const lines: SharedSettlementLine[] = [];
  let partnerAPaidCents = 0;
  let partnerBPaidCents = 0;

  for (const e of input.entries) {
    if (e.txKind !== 'expense' && e.txKind !== 'refund') continue;
    const dateKey = getHkDateKey(e.occurredAt);
    if (input.dateFrom && dateKey < input.dateFrom) continue;
    if (input.dateTo && dateKey > input.dateTo) continue;
    if (tagLower && !(e.tags ?? []).some((t) => t.toLowerCase() === tagLower)) continue;

    const signedAmountCents = e.txKind === 'expense' ? e.amountCents : -e.amountCents;
    const payer: SharedPayer = input.payerByEntryId[e.id] ?? 'A';
    if (payer === 'A') partnerAPaidCents += signedAmountCents;
    else partnerBPaidCents += signedAmountCents;

    const categoryName =
      e.lines
        .filter((l) => l.accountKind === 'expense')
        .map((l) => l.accountName)
        .join('+') || '未分類';

    lines.push({
      entryId: e.id,
      dateKey,
      merchantName: e.merchantName,
      categoryName,
      signedAmountCents,
      payer,
    });
  }

  lines.sort((a, b) => b.dateKey.localeCompare(a.dateKey));

  const totalNetExpenseCents = partnerAPaidCents + partnerBPaidCents;
  const partnerAShareCents = Math.round((totalNetExpenseCents * ratioAPercent) / 100);
  const partnerBShareCents = totalNetExpenseCents - partnerAShareCents;

  // 若 A 實付 > A 應付，差額即為 B 需轉帳給 A 的金額
  const netTransferBToACents = partnerAPaidCents - partnerAShareCents;

  const transferInstruction =
    netTransferBToACents === 0
      ? `🎉 ${partnerAName} 與 ${partnerBName} 已完全平帳，無須轉帳！`
      : netTransferBToACents > 0
        ? `${partnerBName} 應轉帳 ${formatHkd(netTransferBToACents)} 給 ${partnerAName}`
        : `${partnerAName} 應轉帳 ${formatHkd(-netTransferBToACents)} 給 ${partnerBName}`;

  const headerTitle = input.scopeTitle || (input.tagFilter ? `#${input.tagFilter} 對數單` : '共同開支對數單');
  const topLines = lines
    .slice(0, 20)
    .map(
      (l) =>
        `• ${l.dateKey.slice(5)} ${l.merchantName} ${formatHkd(l.signedAmountCents)}（${l.payer === 'A' ? partnerAName : partnerBName}先付）`,
    )
    .join('\n');

  const shareText = [
    `💑 智帳通｜${headerTitle}`,
    `────────────────`,
    `總共同支出：${formatHkd(totalNetExpenseCents)}（共 ${lines.length} 筆）`,
    `分攤比例：${partnerAName} ${ratioAPercent}% / ${partnerBName} ${ratioBPercent}%`,
    `• ${partnerAName} 已付 ${formatHkd(partnerAPaidCents)}（應承擔 ${formatHkd(partnerAShareCents)}）`,
    `• ${partnerBName} 已付 ${formatHkd(partnerBPaidCents)}（應承擔 ${formatHkd(partnerBShareCents)}）`,
    `────────────────`,
    `✅ 結算結果：${transferInstruction}`,
    ...(lines.length > 0
      ? [
          '',
          `明細摘要${lines.length > 20 ? `（顯示最新 20 / ${lines.length} 筆）` : ''}：`,
          topLines,
        ]
      : []),
  ].join('\n');

  return {
    partnerAName,
    partnerBName,
    ratioAPercent,
    ratioBPercent,
    totalNetExpenseCents,
    partnerAPaidCents,
    partnerBPaidCents,
    partnerAShareCents,
    partnerBShareCents,
    netTransferBToACents,
    transferInstruction,
    lines,
    shareText,
  };
}
