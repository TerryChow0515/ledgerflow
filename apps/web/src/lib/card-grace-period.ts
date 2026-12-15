import { getDaysInMonth, getHkDateParts, type AccountDto } from '@ledgerflow/shared';

export interface CreditCardGraceInfo {
  accountId: string;
  accountName: string;
  accountIcon: string;
  statementDay: number;
  paymentDueDay: number;
  /** 今日簽帳距離對應還款到期日之實際免息天數 */
  graceDays: number;
  /** 本筆簽帳將計入的截數日 ('YYYY-MM-DD') */
  nextStatementDateKey: string;
  /** 對應還款到期日 ('YYYY-MM-DD') */
  paymentDueDateKey: string;
  /** 免息期 >= 45 天視為黃金刷卡窗口 */
  isOptimalWindow: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (((total % 12) + 12) % 12) + 1;
  return { year: nextYear, month: nextMonth };
}

function clampDateUtc(year: number, month: number, dayOfMonth: number): {
  utcMs: number;
  dateKey: string;
} {
  const clampedDay = Math.max(1, Math.min(dayOfMonth, getDaysInMonth(year, month)));
  return {
    utcMs: Date.UTC(year, month - 1, clampedDay),
    dateKey: `${year}-${pad2(month)}-${pad2(clampedDay)}`,
  };
}

/**
 * 依據香港時區（UTC+8）與信用卡截數日／還款日，計算今日簽帳可享有的實際免息還款天數：
 * - 若今日 <= 本月截數日：計入本月結單（免息期較短）
 * - 若今日 > 本月截數日：計入下月結單（剛過截數日即享最長 50+ 天免息期）
 * - 還款日若與截數日相距 >= 10 天且在同月之後，屬結單同月還款；否則落入結單翌月。
 */
export function computeCardGracePeriod(
  account: Pick<AccountDto, 'id' | 'name' | 'icon' | 'kind' | 'isActive' | 'statementDay' | 'paymentDueDay'>,
  now: Date = new Date(),
): CreditCardGraceInfo | null {
  if (account.kind !== 'liability' || !account.isActive) return null;
  const stmtDay = account.statementDay;
  const dueDay = account.paymentDueDay;
  if (
    typeof stmtDay !== 'number' ||
    !Number.isInteger(stmtDay) ||
    stmtDay < 1 ||
    stmtDay > 31 ||
    typeof dueDay !== 'number' ||
    !Number.isInteger(dueDay) ||
    dueDay < 1 ||
    dueDay > 31
  ) {
    return null;
  }

  const hk = getHkDateParts(now);
  const todayUtc = Date.UTC(hk.year, hk.month - 1, hk.day);
  const thisMonthStmtDay = Math.min(stmtDay, hk.daysInMonth);

  const stmtYM =
    hk.day <= thisMonthStmtDay
      ? { year: hk.year, month: hk.month }
      : addMonths(hk.year, hk.month, 1);
  const stmtDate = clampDateUtc(stmtYM.year, stmtYM.month, stmtDay);

  // 香港銀行信用卡還款日一般為截數日後約 18–26 天
  const dueInSameMonth = dueDay > stmtDay && dueDay - stmtDay >= 10;
  const dueYM = dueInSameMonth ? stmtYM : addMonths(stmtYM.year, stmtYM.month, 1);
  const dueDate = clampDateUtc(dueYM.year, dueYM.month, dueDay);

  const graceDays = Math.max(0, Math.round((dueDate.utcMs - todayUtc) / DAY_MS));

  return {
    accountId: account.id,
    accountName: account.name,
    accountIcon: account.icon || '💳',
    statementDay: stmtDay,
    paymentDueDay: dueDay,
    graceDays,
    nextStatementDateKey: stmtDate.dateKey,
    paymentDueDateKey: dueDate.dateKey,
    isOptimalWindow: graceDays >= 45,
  };
}

/**
 * 依今日免息天數由長至短排序所有已設定截數日與還款日的啟用信用卡。
 */
export function rankCreditCardsByGracePeriod(
  accounts: AccountDto[],
  now: Date = new Date(),
): CreditCardGraceInfo[] {
  const list: CreditCardGraceInfo[] = [];
  for (const acc of accounts) {
    const info = computeCardGracePeriod(acc, now);
    if (info) list.push(info);
  }
  return list.sort((a, b) => {
    if (b.graceDays !== a.graceDays) return b.graceDays - a.graceDays;
    return a.accountName.localeCompare(b.accountName);
  });
}
