import { formatHkDateTime, type AnalyticsResponseDto } from '@ledgerflow/shared';
import { computeInvestmentPnL, computeTimeDepositMetrics } from './asset-portfolio';
import { buildPdfFromJpegPages } from './pdf-writer';
import { displayHkd } from './privacy';
import { computeLocalAnalytics, computeLocalDashboardSummary } from './local-engine/vault-analytics';
import { getActiveLedgerMeta, loadVault } from './local-engine/vault-store';

export interface PdfHoldingRow {
  name: string;
  kindLabel: string;
  valueCents: number;
  gainPercent: number | null;
  note: string | null;
}

export interface PdfLargeTransactionRow {
  date: string;
  merchant: string;
  categoryName: string;
  amountCents: number;
}

export interface PdfBudgetRow {
  name: string;
  icon: string;
  spentCents: number;
  allocatedCents: number;
  usedPercent: number;
}

export interface MonthlyPdfReportData {
  ledgerName: string;
  generatedAt: string;
  cycleLabel: string;
  cycleStartDate: string;
  cycleEndDate: string;
  incomeCents: number;
  expenseCents: number;
  netCents: number;
  expenseDeltaPercent: number | null;
  savingsRatePct: number | null;
  trend: Array<{ label: string; incomeCents: number; expenseCents: number; isCurrent: boolean }>;
  categories: AnalyticsResponseDto['categoryBreakdown'];
  budgetRows: PdfBudgetRow[];
  budgetTotals: { spentCents: number; allocatedCents: number } | null;
  netWorth: {
    liquidCents: number;
    nonLiquidCents: number;
    debtCents: number;
    totalCents: number;
  };
  holdings: PdfHoldingRow[];
  largeTransactions: PdfLargeTransactionRow[];
}

const HOLDING_KIND_LABEL: Record<string, string> = {
  investment: '股票／ETF',
  mpf: '強積金',
  time_deposit: '定期存款',
};

export async function buildMonthlyPdfReportData(cycleOffset: number): Promise<MonthlyPdfReportData> {
  const [vault, analytics, summary] = await Promise.all([
    loadVault(),
    computeLocalAnalytics(cycleOffset),
    computeLocalDashboardSummary(),
  ]);

  const budgetRows: PdfBudgetRow[] = analytics.categoryBreakdown
    .filter((c) => c.allocatedCents > 0)
    .map((c) => ({
      name: c.expenseAccountName,
      icon: c.icon,
      spentCents: c.spentCents,
      allocatedCents: c.allocatedCents,
      usedPercent: Math.round((c.spentCents / c.allocatedCents) * 100),
    }))
    .sort((a, b) => b.usedPercent - a.usedPercent);

  const budgetTotals =
    budgetRows.length > 0
      ? {
          spentCents: budgetRows.reduce((s, r) => s + r.spentCents, 0),
          allocatedCents: budgetRows.reduce((s, r) => s + r.allocatedCents, 0),
        }
      : null;

  const holdings: PdfHoldingRow[] = [];
  for (const acc of vault.accounts) {
    if (acc.kind !== 'asset' || !acc.isActive) continue;
    if (acc.subType !== 'investment' && acc.subType !== 'mpf' && acc.subType !== 'time_deposit') continue;
    const meta = vault.assetMeta?.[acc.id];
    let gainPercent: number | null = null;
    let note: string | null = null;
    if (acc.subType === 'time_deposit') {
      const td = computeTimeDepositMetrics(acc.balanceCents, meta);
      if (td.aprBps !== null) note = `年利率 ${(td.aprBps / 100).toFixed(2)}%`;
      if (td.maturityDate) note = `${note ? `${note} · ` : ''}到期 ${td.maturityDate}`;
    } else {
      gainPercent = computeInvestmentPnL(acc.balanceCents, meta).gainPercent;
    }
    holdings.push({
      name: acc.name,
      kindLabel: HOLDING_KIND_LABEL[acc.subType] ?? '',
      valueCents: acc.balanceCents,
      gainPercent,
      note,
    });
  }
  holdings.sort((a, b) => b.valueCents - a.valueCents);

  const savingsRatePct =
    analytics.totalIncomeCents > 0
      ? Math.round(((analytics.totalIncomeCents - analytics.totalExpenseCents) / analytics.totalIncomeCents) * 100)
      : null;

  const safe = summary.safeToSpend;
  const nonLiquidCents = safe.nonLiquidAssetsCents ?? 0;

  return {
    ledgerName: getActiveLedgerMeta().name,
    generatedAt: new Date().toISOString(),
    cycleLabel: analytics.cycleLabel,
    cycleStartDate: analytics.cycleStartDate,
    cycleEndDate: analytics.cycleEndDate,
    incomeCents: analytics.totalIncomeCents,
    expenseCents: analytics.totalExpenseCents,
    netCents: analytics.netCashflowCents,
    expenseDeltaPercent: analytics.expenseDeltaPercent,
    savingsRatePct,
    trend: analytics.trend.map((t) => ({
      label: t.shortLabel,
      incomeCents: t.incomeCents,
      expenseCents: t.expenseCents,
      isCurrent: t.cycleOffset === analytics.cycleOffset,
    })),
    categories: analytics.categoryBreakdown,
    budgetRows,
    budgetTotals,
    netWorth: {
      liquidCents: safe.liquidAssetsCents,
      nonLiquidCents,
      debtCents: safe.creditDebtCents,
      totalCents: safe.totalNetWorthCents ?? safe.liquidAssetsCents + nonLiquidCents - safe.creditDebtCents,
    },
    holdings,
    largeTransactions: analytics.topExpenses.map((e) => ({
      date: formatHkDateTime(e.occurredAt).slice(0, 10),
      merchant: e.merchantName,
      categoryName: e.lines.find((l) => l.accountKind === 'expense')?.accountName ?? '',
      amountCents: e.amountCents,
    })),
  };
}

// ---------------------------------------------------------------------------
// Canvas 渲染（僅瀏覽器）
// ---------------------------------------------------------------------------

const PAGE_W = 1240;
const PAGE_H = 1754;
const MARGIN = 80;
const CONTENT_W = PAGE_W - MARGIN * 2;
const FOOTER_H = 70;

const C = {
  ink: '#1D1D1F',
  sub: '#6E6E73',
  mute: '#8E8E93',
  line: '#E5E5EA',
  panel: '#F2F2F7',
  blue: '#007AFF',
  green: '#34C759',
  red: '#FF3B30',
  orange: '#FF9500',
};
const SLICE_COLORS = ['#007AFF', '#34C759', '#FF9500', '#AF52DE', '#FF3B30', '#5AC8FA', '#FF2D55', '#5856D6'];
const FONT_STACK =
  '-apple-system, "PingFang HK", "PingFang TC", "Microsoft JhengHei", "Noto Sans CJK TC", "Noto Sans TC", sans-serif';

class Pager {
  readonly pages: HTMLCanvasElement[] = [];
  ctx!: CanvasRenderingContext2D;
  y = MARGIN;

  constructor() {
    this.newPage();
  }

  newPage(): void {
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('此環境不支援 Canvas，無法生成 PDF');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.textBaseline = 'alphabetic';
    this.pages.push(canvas);
    this.ctx = ctx;
    this.y = MARGIN;
  }

  ensure(height: number): void {
    if (this.y + height > PAGE_H - FOOTER_H - 20) this.newPage();
  }

  font(sizePx: number, weight: 400 | 500 | 600 | 700 = 400): void {
    this.ctx.font = `${weight} ${sizePx}px ${FONT_STACK}`;
  }

  text(
    value: string,
    x: number,
    y: number,
    opts: { size?: number; weight?: 400 | 500 | 600 | 700; color?: string; align?: CanvasTextAlign; maxWidth?: number } = {},
  ): void {
    const { size = 26, weight = 400, color = C.ink, align = 'left', maxWidth } = opts;
    this.font(size, weight);
    this.ctx.fillStyle = color;
    this.ctx.textAlign = align;
    this.ctx.fillText(maxWidth ? fitText(this.ctx, value, maxWidth) : value, x, y);
  }

  roundRect(x: number, y: number, w: number, h: number, r: number, fill: string): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  sectionTitle(title: string): void {
    this.ensure(110);
    this.y += 34;
    this.text(title, MARGIN, this.y, { size: 32, weight: 700 });
    this.y += 14;
    this.ctx.fillStyle = C.line;
    this.ctx.fillRect(MARGIN, this.y, CONTENT_W, 2);
    this.y += 38;
  }
}

function fitText(ctx: CanvasRenderingContext2D, value: string, maxWidth: number): string {
  if (ctx.measureText(value).width <= maxWidth) return value;
  let out = value;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
  return `${out}…`;
}

function pctColor(percent: number): string {
  if (percent > 100) return C.red;
  if (percent >= 80) return C.orange;
  return C.green;
}

export function renderMonthlyReportPages(
  data: MonthlyPdfReportData,
  hideAmounts: boolean,
): HTMLCanvasElement[] {
  const p = new Pager();
  const money = (cents: number, opts?: { showSign?: boolean }) =>
    displayHkd(cents, hideAmounts, { hideZeroCents: true, ...opts });

  // 標題
  p.roundRect(MARGIN, p.y, CONTENT_W, 190, 28, C.blue);
  p.text('智帳通 月度財務總結', MARGIN + 44, p.y + 78, { size: 46, weight: 700, color: '#FFFFFF' });
  p.text(`${data.cycleLabel}　${data.cycleStartDate} 至 ${data.cycleEndDate}`, MARGIN + 44, p.y + 128, {
    size: 26,
    color: '#FFFFFF',
  });
  p.text(
    `帳本：${data.ledgerName}　生成於 ${formatHkDateTime(data.generatedAt)}${hideAmounts ? '　（金額已隱藏）' : ''}`,
    MARGIN + 44,
    p.y + 164,
    { size: 22, color: 'rgba(255,255,255,0.85)' },
  );
  p.y += 190;

  // 收支概覽
  p.sectionTitle('收支概覽');
  const cardW = (CONTENT_W - 40) / 3;
  const cards: Array<{ label: string; value: string; color: string }> = [
    { label: '總收入', value: money(data.incomeCents), color: C.green },
    { label: '總支出', value: money(data.expenseCents), color: C.red },
    { label: '淨現金流', value: money(data.netCents, { showSign: true }), color: data.netCents >= 0 ? C.green : C.red },
  ];
  p.ensure(150);
  cards.forEach((card, i) => {
    const x = MARGIN + i * (cardW + 20);
    p.roundRect(x, p.y, cardW, 130, 20, C.panel);
    p.text(card.label, x + 28, p.y + 44, { size: 22, color: C.sub });
    p.text(card.value, x + 28, p.y + 100, { size: 38, weight: 700, color: card.color, maxWidth: cardW - 56 });
  });
  p.y += 160;
  const deltaText =
    data.expenseDeltaPercent === null
      ? '上期無支出紀錄，未能比較'
      : `支出較上期${data.expenseDeltaPercent > 0 ? '增加' : data.expenseDeltaPercent < 0 ? '減少' : '持平'} ${Math.abs(data.expenseDeltaPercent)}%`;
  const savingsText = data.savingsRatePct === null ? '' : `　·　儲蓄率 ${data.savingsRatePct}%`;
  p.text(`${deltaText}${savingsText}`, MARGIN, p.y, { size: 24, color: C.sub });
  p.y += 20;

  // 六期趨勢
  p.sectionTitle('近六期收支趨勢');
  const chartH = 240;
  p.ensure(chartH + 70);
  const maxVal = Math.max(1, ...data.trend.flatMap((t) => [t.incomeCents, t.expenseCents]));
  const groupW = CONTENT_W / Math.max(1, data.trend.length);
  const baseY = p.y + chartH;
  data.trend.forEach((t, i) => {
    const gx = MARGIN + i * groupW;
    const barW = Math.min(46, groupW / 3);
    const incH = Math.round((t.incomeCents / maxVal) * (chartH - 20));
    const expH = Math.round((Math.max(0, t.expenseCents) / maxVal) * (chartH - 20));
    p.ctx.fillStyle = t.isCurrent ? C.green : '#A8E6B8';
    p.ctx.fillRect(gx + groupW / 2 - barW - 4, baseY - incH, barW, incH);
    p.ctx.fillStyle = t.isCurrent ? C.red : '#FFB3AE';
    p.ctx.fillRect(gx + groupW / 2 + 4, baseY - expH, barW, expH);
    p.text(t.label, gx + groupW / 2, baseY + 36, {
      size: 22,
      weight: t.isCurrent ? 700 : 400,
      color: t.isCurrent ? C.ink : C.sub,
      align: 'center',
    });
  });
  p.ctx.fillStyle = C.line;
  p.ctx.fillRect(MARGIN, baseY, CONTENT_W, 2);
  p.y = baseY + 96;
  p.ctx.fillStyle = C.green;
  p.ctx.fillRect(MARGIN, p.y - 18, 22, 22);
  p.text('收入', MARGIN + 34, p.y, { size: 22, color: C.sub });
  p.ctx.fillStyle = C.red;
  p.ctx.fillRect(MARGIN + 120, p.y - 18, 22, 22);
  p.text('支出', MARGIN + 154, p.y, { size: 22, color: C.sub });
  p.y += 20;

  // 分類佔比
  p.sectionTitle('支出分類佔比');
  const topCats = data.categories.slice(0, 8);
  if (topCats.length === 0) {
    p.text('本期暫無支出紀錄', MARGIN, p.y, { size: 24, color: C.mute });
    p.y += 40;
  }
  topCats.forEach((cat, i) => {
    p.ensure(70);
    p.text(`${cat.icon} ${cat.expenseAccountName}`, MARGIN, p.y + 22, { size: 26, maxWidth: 320 });
    const barX = MARGIN + 340;
    const barMax = CONTENT_W - 340 - 250;
    p.roundRect(barX, p.y + 4, barMax, 26, 13, C.panel);
    const w = Math.max(26, Math.round((cat.percentage / 100) * barMax));
    p.roundRect(barX, p.y + 4, w, 26, 13, SLICE_COLORS[i % SLICE_COLORS.length]!);
    p.text(`${cat.percentage}%`, barX + barMax + 24, p.y + 26, { size: 24, weight: 600, color: C.sub });
    p.text(money(cat.spentCents), MARGIN + CONTENT_W, p.y + 26, { size: 24, weight: 600, align: 'right' });
    p.y += 58;
  });

  // 預算執行
  p.sectionTitle('預算執行');
  if (data.budgetRows.length === 0) {
    p.text('本期未設定分類預算', MARGIN, p.y, { size: 24, color: C.mute });
    p.y += 40;
  } else {
    if (data.budgetTotals) {
      const used = Math.round((data.budgetTotals.spentCents / data.budgetTotals.allocatedCents) * 100);
      p.text(
        `整體：已用 ${money(data.budgetTotals.spentCents)} / 預算 ${money(data.budgetTotals.allocatedCents)}（${used}%）`,
        MARGIN,
        p.y,
        { size: 26, weight: 600, color: pctColor(used) },
      );
      p.y += 50;
    }
    data.budgetRows.slice(0, 10).forEach((row) => {
      p.ensure(70);
      p.text(`${row.icon} ${row.name}`, MARGIN, p.y + 22, { size: 26, maxWidth: 320 });
      const barX = MARGIN + 340;
      const barMax = CONTENT_W - 340 - 250;
      p.roundRect(barX, p.y + 4, barMax, 26, 13, C.panel);
      const w = Math.max(26, Math.round((Math.min(row.usedPercent, 100) / 100) * barMax));
      p.roundRect(barX, p.y + 4, w, 26, 13, pctColor(row.usedPercent));
      p.text(`${row.usedPercent}%`, barX + barMax + 24, p.y + 26, {
        size: 24,
        weight: 700,
        color: pctColor(row.usedPercent),
      });
      p.text(`${money(row.spentCents)} / ${money(row.allocatedCents)}`, MARGIN + CONTENT_W, p.y + 26, {
        size: 22,
        color: C.sub,
        align: 'right',
      });
      p.y += 58;
    });
  }

  // 資產淨值
  p.sectionTitle('資產淨值（截至匯出日）');
  const nwRows: Array<[string, string, string]> = [
    ['流動資產', money(data.netWorth.liquidCents), C.ink],
    ['非流動資產（定存／投資／強積金）', money(data.netWorth.nonLiquidCents), C.ink],
    ['信用卡及負債', money(-Math.abs(data.netWorth.debtCents)), C.red],
    ['總淨資產', money(data.netWorth.totalCents), C.blue],
  ];
  nwRows.forEach(([label, value, color], i) => {
    p.ensure(60);
    const last = i === nwRows.length - 1;
    p.text(label, MARGIN, p.y + 20, { size: last ? 28 : 25, weight: last ? 700 : 400, color: last ? C.ink : C.sub });
    p.text(value, MARGIN + CONTENT_W, p.y + 20, { size: last ? 32 : 26, weight: 700, color, align: 'right' });
    p.y += 54;
  });
  if (data.holdings.length > 0) {
    p.y += 10;
    p.text('投資及存款明細', MARGIN, p.y + 10, { size: 26, weight: 600 });
    p.y += 44;
    data.holdings.slice(0, 10).forEach((h) => {
      p.ensure(60);
      p.text(h.name, MARGIN, p.y + 20, { size: 25, maxWidth: 360 });
      p.text(h.kindLabel, MARGIN + 380, p.y + 20, { size: 22, color: C.mute });
      const extra =
        h.gainPercent !== null
          ? `${h.gainPercent >= 0 ? '+' : ''}${h.gainPercent}%`
          : (h.note ?? '');
      p.text(extra, MARGIN + 600, p.y + 20, {
        size: 22,
        color: h.gainPercent === null ? C.mute : h.gainPercent >= 0 ? C.green : C.red,
        maxWidth: 330,
      });
      p.text(money(h.valueCents), MARGIN + CONTENT_W, p.y + 20, { size: 25, weight: 600, align: 'right' });
      p.y += 50;
    });
  }

  // 大額交易
  p.sectionTitle('大額支出 Top 5');
  if (data.largeTransactions.length === 0) {
    p.text('本期暫無支出紀錄', MARGIN, p.y, { size: 24, color: C.mute });
    p.y += 40;
  }
  data.largeTransactions.forEach((tx) => {
    p.ensure(80);
    p.text(tx.merchant, MARGIN, p.y + 22, { size: 26, weight: 600, maxWidth: 560 });
    p.text(`${tx.date}　${tx.categoryName}`, MARGIN, p.y + 52, { size: 21, color: C.mute, maxWidth: 560 });
    p.text(money(tx.amountCents), MARGIN + CONTENT_W, p.y + 30, { size: 28, weight: 700, color: C.red, align: 'right' });
    p.y += 80;
  });

  // 頁腳
  p.pages.forEach((canvas, i) => {
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = C.line;
    ctx.fillRect(MARGIN, PAGE_H - FOOTER_H, CONTENT_W, 2);
    ctx.font = `400 20px ${FONT_STACK}`;
    ctx.fillStyle = C.mute;
    ctx.textAlign = 'left';
    ctx.fillText('由智帳通 LedgerFlow 於本機生成　資料不經任何伺服器', MARGIN, PAGE_H - 28);
    ctx.textAlign = 'right';
    ctx.fillText(`第 ${i + 1} / ${p.pages.length} 頁`, PAGE_W - MARGIN, PAGE_H - 28);
  });

  return p.pages;
}

function canvasToJpegBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('無法生成 PDF 頁面圖片'));
          return;
        }
        void blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject);
      },
      'image/jpeg',
      0.92,
    );
  });
}

export async function exportMonthlyPdf(
  cycleOffset: number,
  options: { hideAmounts: boolean },
): Promise<{ filename: string; blob: Blob }> {
  const data = await buildMonthlyPdfReportData(cycleOffset);
  const canvases = renderMonthlyReportPages(data, options.hideAmounts);
  const pages = [];
  for (const canvas of canvases) {
    pages.push({ jpeg: await canvasToJpegBytes(canvas), widthPx: canvas.width, heightPx: canvas.height });
  }
  const pdf = buildPdfFromJpegPages(pages, `LedgerFlow ${data.cycleLabel}`);
  const cycleKey = data.cycleLabel.replace(/[^\w\u4e00-\u9fff-]+/g, '_');
  return {
    filename: `LedgerFlow_月度總結_${cycleKey}${options.hideAmounts ? '_隱藏金額' : ''}.pdf`,
    blob: new Blob([pdf as BlobPart], { type: 'application/pdf' }),
  };
}

/** 優先使用系統分享面板（iOS／Android），不支援時改為下載檔案 */
export async function deliverPdf(filename: string, blob: Blob): Promise<'shared' | 'downloaded'> {
  const file = new File([blob], filename, { type: 'application/pdf' });
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: filename });
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'downloaded';
}
