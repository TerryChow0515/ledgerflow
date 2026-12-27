/**
 * 安全的四則運算計算機解析器（支援 +、-、×、÷），絕不使用 eval()。
 */
export function evaluateCalculatorExpression(expr: string): number | null {
  const normalized = expr
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/\s+/g, '');

  if (!normalized) return null;

  // 若尾端停在運算符號，自動截掉尾端符號計算目前預覽值
  const trimmed = normalized.replace(/[+\-*/.]+$/, '');
  if (!trimmed) return null;

  // 拆詞：數字與運算子
  const tokens: string[] = [];
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i]!;
    if ('+-*/'.includes(ch)) {
      // 處理開頭或運算子後的負號
      if (ch === '-' && (tokens.length === 0 || '+-*/'.includes(tokens[tokens.length - 1]!))) {
        let num = '-';
        i += 1;
        while (i < trimmed.length && /[\d.]/.test(trimmed[i]!)) {
          num += trimmed[i]!;
          i += 1;
        }
        tokens.push(num);
        continue;
      }
      tokens.push(ch);
      i += 1;
      continue;
    }
    if (/[\d.]/.test(ch)) {
      let num = '';
      while (i < trimmed.length && /[\d.]/.test(trimmed[i]!)) {
        num += trimmed[i]!;
        i += 1;
      }
      tokens.push(num);
      continue;
    }
    return null;
  }

  if (tokens.length === 0) return null;

  // 第一輪：乘除（左至右）
  const addSubTokens: Array<number | '+' | '-'> = [];
  let idx = 0;
  const firstNum = Number(tokens[0]);
  if (!Number.isFinite(firstNum)) return null;
  let current = firstNum;
  idx = 1;

  while (idx < tokens.length) {
    const op = tokens[idx];
    const nextRaw = tokens[idx + 1];
    if (!op || nextRaw === undefined) break;
    const nextNum = Number(nextRaw);
    if (!Number.isFinite(nextNum)) return null;

    if (op === '*') {
      current = current * nextNum;
    } else if (op === '/') {
      if (nextNum === 0) return null;
      current = current / nextNum;
    } else if (op === '+' || op === '-') {
      addSubTokens.push(current, op);
      current = nextNum;
    } else {
      return null;
    }
    idx += 2;
  }
  addSubTokens.push(current);

  // 第二輪：加減（左至右）
  let result = addSubTokens[0] as number;
  for (let j = 1; j < addSubTokens.length; j += 2) {
    const op = addSubTokens[j];
    const val = addSubTokens[j + 1] as number;
    if (op === '+') result += val;
    else if (op === '-') result -= val;
  }

  if (!Number.isFinite(result)) return null;
  return result;
}

export function hasCalculatorOperator(expr: string): boolean {
  return /[+\-×÷]/.test(expr.slice(1));
}

/**
 * 為輸入中或含四則運算符號的金額算式加上千分位逗號，同時保留小數點及末尾輸入中的零。
 */
export function formatCalculatorExpressionWithCommas(expr: string): string {
  if (!expr) return '';
  return expr.replace(/\d+(?:\.\d*)?/g, (num) => {
    const dotIdx = num.indexOf('.');
    const intPart = dotIdx >= 0 ? num.slice(0, dotIdx) : num;
    const decPart = dotIdx >= 0 ? num.slice(dotIdx) : '';
    const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${formattedInt}${decPart}`;
  });
}

/**
 * 偵測輸入算式或運算結果是否超過兩位小數（例如 12.345 或 10÷3 = 3.3333...），以便提示自動四捨五入。
 */
export function hasExcessDecimalPrecision(expr: string, evalValue: number | null): boolean {
  if (/\.\d{3,}/.test(expr)) return true;
  if (evalValue !== null && Number.isFinite(evalValue)) {
    const scaled = evalValue * 100;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6) return true;
  }
  return false;
}
