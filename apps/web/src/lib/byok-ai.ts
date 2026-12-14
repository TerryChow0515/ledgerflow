import {
  DEFAULT_FX_RATES_TO_HKD,
  formatHkd,
  getHkDateParts,
  type AiAssistantRequestInput,
  type AiAssistantResponseDto,
  type ReceiptOcrDraftDto,
} from '@ledgerflow/shared';
import { nativePrefs, nativeSecrets } from './native';
import { computeLocalAnalytics, computeLocalDashboardSummary } from './local-engine/vault-analytics';
import { getLocalReceipt, loadVault, SYSTEM_UNCAT_NAME, toEpochMs } from './local-engine/vault-store';

export type ByokAiProvider = 'gemini' | 'openrouter' | 'custom';

export interface ByokAiSettings {
  provider: ByokAiProvider;
  apiKey: string;
  model: string;
  baseUrl: string;
}

const BYOK_AI_STORAGE_KEY = 'ledgerflow-byok-ai-v3';
const BYOK_KEYCHAIN_NAME = 'byok-api-key';

/** 原生 App 的 API Key 存於系統 Keychain，這裡只保留啟動後載入的記憶體副本 */
let keychainApiKey: string | null = null;

interface StoredByokAiSettings extends Partial<ByokAiSettings> {
  /** 為 true 代表 apiKey 存於 Keychain，儲存的 JSON 不含金鑰 */
  keychain?: boolean;
}

export const BYOK_PROVIDER_PRESETS: Record<
  ByokAiProvider,
  { label: string; defaultModel: string; defaultBaseUrl: string; hint: string }
> = {
  gemini: {
    label: 'Google Gemini (AI Studio 免費 Key)',
    defaultModel: 'gemini-3.8-flash',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    hint: '免費免信用卡（香港連線若遇地區限制，可開 VPN 或改用下方 OpenRouter）',
  },
  openrouter: {
    label: 'OpenRouter（香港免 VPN · 多款免費模型）',
    defaultModel: 'google/gemini-2.0-flash-exp:free',
    defaultBaseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    hint: '香港直連無地區限制，支援免費視覺模型作 AI 助手與收據讀單',
  },
  custom: {
    label: '自訂 OpenAI 相容端點',
    defaultModel: 'gpt-4o-mini',
    defaultBaseUrl: 'https://api.openai.com/v1/chat/completions',
    hint: '支援 Groq、DeepSeek、SiliconFlow 或任何 OpenAI 相容 API',
  },
};

export function readByokAiSettingsSync(): ByokAiSettings | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(BYOK_AI_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredByokAiSettings;
    const apiKey = (parsed.keychain ? keychainApiKey : parsed.apiKey)?.trim();
    if (!apiKey) return null;
    const provider: ByokAiProvider =
      parsed.provider === 'openrouter' || parsed.provider === 'custom' ? parsed.provider : 'gemini';
    const preset = BYOK_PROVIDER_PRESETS[provider];
    return {
      provider,
      apiKey,
      model: parsed.model?.trim() || preset.defaultModel,
      baseUrl: parsed.baseUrl?.trim() || preset.defaultBaseUrl,
    };
  } catch {
    return null;
  }
}

export async function hydrateByokAiSettings(): Promise<ByokAiSettings | null> {
  const raw = await nativePrefs.get(BYOK_AI_STORAGE_KEY);
  if (!raw) {
    // 重新安裝 App 後 Keychain 可能殘留舊金鑰，沒有設定檔時一併清除
    keychainApiKey = null;
    await nativeSecrets.remove(BYOK_KEYCHAIN_NAME);
    return readByokAiSettingsSync();
  }

  let toStore = raw;
  if (nativeSecrets.isAvailable()) {
    try {
      const parsed = JSON.parse(raw) as StoredByokAiSettings;
      if (parsed.keychain) {
        keychainApiKey = await nativeSecrets.get(BYOK_KEYCHAIN_NAME);
      } else if (parsed.apiKey?.trim()) {
        // 舊版明文金鑰一次性搬入 Keychain；搬移失敗則保留原狀以免遺失
        const apiKey = parsed.apiKey.trim();
        if (await nativeSecrets.set(BYOK_KEYCHAIN_NAME, apiKey)) {
          keychainApiKey = apiKey;
          const { apiKey: _plain, ...rest } = parsed;
          toStore = JSON.stringify({ ...rest, keychain: true });
          await nativePrefs.set(BYOK_AI_STORAGE_KEY, toStore);
        }
      }
    } catch {
      // 設定檔損毀時沿用原內容
    }
  }

  try {
    window.localStorage.setItem(BYOK_AI_STORAGE_KEY, toStore);
  } catch {
    // ignore
  }
  return readByokAiSettingsSync();
}

export function validateByokAiBaseUrl(baseUrl: string): string {
  const clean = baseUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('無效的 AI Base URL，請輸入完整 https:// 網址');
  }
  const isLocalDev =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocalDev) {
    throw new Error('為保護 API Key 與帳本私隱，自訂 AI 端點必須使用 https:// 加密連線');
  }
  return clean;
}

export async function saveByokAiSettings(settings: ByokAiSettings | null): Promise<void> {
  if (!settings || !settings.apiKey.trim()) {
    keychainApiKey = null;
    await nativeSecrets.remove(BYOK_KEYCHAIN_NAME);
    await nativePrefs.remove(BYOK_AI_STORAGE_KEY);
    return;
  }
  const safeBaseUrl = validateByokAiBaseUrl(settings.baseUrl);
  const apiKey = settings.apiKey.trim();
  if (nativeSecrets.isAvailable()) {
    if (!(await nativeSecrets.set(BYOK_KEYCHAIN_NAME, apiKey))) {
      throw new Error('無法將 API Key 安全存入系統鑰匙圈，請稍後重試');
    }
    keychainApiKey = apiKey;
    const { apiKey: _omit, ...rest } = settings;
    await nativePrefs.set(
      BYOK_AI_STORAGE_KEY,
      JSON.stringify({ ...rest, baseUrl: safeBaseUrl, keychain: true }),
    );
    return;
  }
  await nativePrefs.set(
    BYOK_AI_STORAGE_KEY,
    JSON.stringify({ ...settings, apiKey, baseUrl: safeBaseUrl }),
  );
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(trimmed);
  if (match && match[1]) return match[1].trim();
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const CHUNK = 8192;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    for (let j = 0; j < slice.length; j++) {
      binary += String.fromCharCode(slice[j]!);
    }
  }
  return btoa(binary);
}

export async function callByokJson<T>(
  settings: ByokAiSettings,
  systemPrompt: string,
  userText: string,
  image?: { mimeType: string; base64: string },
): Promise<T> {
  const safeBaseUrl = validateByokAiBaseUrl(settings.baseUrl);
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 30_000);

  try {
    if (settings.provider === 'gemini') {
      const base = safeBaseUrl.replace(/\/+$/, '');
      const url = `${base}/models/${encodeURIComponent(settings.model)}:generateContent`;
      const parts: Array<Record<string, unknown>> = [{ text: userText }];
      if (image) {
        parts.push({ inlineData: { mimeType: image.mimeType, data: image.base64 } });
      }
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': settings.apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 4096,
            responseMimeType: 'application/json',
          },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        const msg = errBody?.error?.message ?? `HTTP ${res.status}`;
        if (msg.toLowerCase().includes('location is not supported')) {
          throw new Error(
            'Google Gemini 不支援香港 IP 直連；請開啟 VPN，或在「設定 → AI 助手」切換為 OpenRouter（香港免 VPN）。',
          );
        }
        throw new Error(`Gemini 呼叫失敗：${msg}`);
      }

      const data = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const text = (data.candidates?.[0]?.content?.parts ?? [])
        .filter((p) => !p.thought && typeof p.text === 'string')
        .map((p) => p.text!)
        .join('\n');
      return JSON.parse(stripJsonFences(text)) as T;
    }

    // OpenRouter 或自訂 OpenAI 相容端點
    const endpoint = safeBaseUrl.endsWith('/chat/completions')
      ? safeBaseUrl
      : `${safeBaseUrl.replace(/\/+$/, '')}/chat/completions`;
    const userContent: unknown = image
      ? [
          { type: 'text', text: userText },
          {
            type: 'image_url',
            image_url: { url: `data:${image.mimeType};base64,${image.base64}` },
          },
        ]
      : userText;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey}`,
    };
    if (settings.provider === 'openrouter') {
      headers['HTTP-Referer'] = window.location.origin;
      headers['X-Title'] = 'LedgerFlow HK';
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: settings.model,
        temperature: 0.1,
        max_tokens: 2048,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      throw new Error(`AI 服務回應錯誤：${errBody?.error?.message ?? `HTTP ${res.status}`}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content ?? '';
    return JSON.parse(stripJsonFences(text)) as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('AI 回應逾時，請稍後再試');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function testByokAiConnection(settings: ByokAiSettings): Promise<string> {
  const res = await callByokJson<{ ok?: boolean; reply?: string }>(
    settings,
    'Return compact JSON {"ok": true, "reply": "連線正常"} only.',
    'ping',
  );
  return res.reply || '連線正常 ✓';
}

export async function askByokAiAssistant(
  payload: AiAssistantRequestInput,
): Promise<AiAssistantResponseDto> {
  const settings = readByokAiSettingsSync();
  if (!settings) {
    throw new Error(
      '尚未設定個人 AI API Key。請到「設定 → 外觀預算 → 個人 AI 金鑰 (BYOK)」免費填入 Google Gemini 或 OpenRouter Key 即可啟用！',
    );
  }

  const [vault, summary, analytics] = await Promise.all([
    loadVault(),
    computeLocalDashboardSummary(),
    computeLocalAnalytics(0),
  ]);
  const hk = getHkDateParts();

  const paymentAccounts = vault.accounts
    .filter((a) => (a.kind === 'asset' || a.kind === 'liability') && a.isActive)
    .map((a) => ({ id: a.id, name: a.name, kind: a.kind, balanceHkd: formatHkd(a.balanceCents) }));
  const expenseCategories = vault.accounts
    .filter((a) => a.kind === 'expense' && a.isActive)
    .map((a) => ({ id: a.id, name: a.name }));

  const recent20 = vault.entries
    .slice()
    .sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt))
    .slice(0, 20)
    .map((e) => ({
      date: e.occurredAt.slice(0, 10),
      kind: e.txKind,
      merchant: e.merchantName,
      amountHkd: (e.amountCents / 100).toFixed(2),
      category: e.lines.find((l) => l.accountKind === 'expense')?.accountName ?? null,
      account:
        e.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability')
          ?.accountName ?? null,
    }));

  const contextJson = JSON.stringify({
    todayHk: hk.dateKey,
    cycleLabel: summary.cycleLabel,
    dailyAllowanceHkd: formatHkd(summary.safeToSpend.dailyAllowanceCents),
    safeToSpendHkd: formatHkd(summary.safeToSpend.safeToSpendCents),
    liquidAssetsHkd: formatHkd(summary.safeToSpend.liquidAssetsCents),
    creditDebtHkd: formatHkd(summary.safeToSpend.creditDebtCents),
    thisCycleExpenseHkd: formatHkd(analytics.totalExpenseCents),
    thisCycleIncomeHkd: formatHkd(analytics.totalIncomeCents),
    categoryBreakdown: analytics.categoryBreakdown.map((c) => ({
      name: c.expenseAccountName,
      spentHkd: (c.spentCents / 100).toFixed(2),
      budgetHkd: (c.allocatedCents / 100).toFixed(2),
    })),
    paymentAccounts,
    expenseCategories,
    recentEntries: recent20,
  });

  const systemPrompt = `你是香港個人複式記帳 App「智帳通 LedgerFlow」的粵語 AI 財務助手。請以自然親切的香港繁體中文回答。
你必須只輸出一個合法 JSON 物件，結構如下：
{
  "intent": "entry_draft" | "qa_answer",
  "answer": "給用戶的簡潔廣東話回覆",
  "drafts": [
    {
      "txKind": "expense" | "income" | "transfer" | "refund",
      "merchantName": "商戶名稱",
      "amountCents": 6800,
      "originalCurrency": "HKD",
      "originalAmountCents": null,
      "fxRate": 1,
      "accountId": "從 paymentAccounts 揀最匹配 id",
      "counterAccountId": null,
      "expenseAccountId": "從 expenseCategories 揀最匹配 id（支出/退款必填）",
      "excludeFromBudget": false,
      "occurredAt": "${hk.dateKey}T12:00:00+08:00",
      "note": null
    }
  ]
}
規則：
1. 若用戶描述消費／收入／轉帳／AA 夾錢，設 intent="entry_draft" 並填妥 drafts（金額一律以整數港仙 amountCents，如 68 蚊 = 6800）。
2. 若用戶查詢消費統計或理財建議，設 intent="qa_answer"，drafts=[]，並嚴格根據提供的真實帳本數據回答，切勿捏造數字。`;

  const historyText = (payload.history ?? [])
    .slice(-6)
    .map((m) => `${m.role === 'user' ? '用戶' : '助手'}: ${m.content}`)
    .join('\n');

  const userPrompt = `【用戶真實帳本摘要】\n${contextJson}\n\n${historyText ? `【近期對話】\n${historyText}\n\n` : ''}【最新訊息】\n${payload.message}`;

  const raw = await callByokJson<{
    intent?: 'entry_draft' | 'qa_answer';
    answer?: string;
    drafts?: Array<Record<string, unknown>>;
  }>(settings, systemPrompt, userPrompt);

  const byId = new Map(vault.accounts.map((a) => [a.id, a]));
  const defaultAcc = paymentAccounts[0];
  const uncat = vault.accounts.find((a) => a.kind === 'expense' && a.name === SYSTEM_UNCAT_NAME);
  const defaultExp = vault.accounts.find((a) => a.kind === 'expense' && a.isActive) ?? uncat;

  const drafts = (raw.drafts ?? []).map((d) => {
    const accId =
      typeof d.accountId === 'string' && byId.has(d.accountId)
        ? d.accountId
        : (defaultAcc?.id ?? '');
    const expId =
      typeof d.expenseAccountId === 'string' && byId.has(d.expenseAccountId)
        ? d.expenseAccountId
        : (defaultExp?.id ?? null);
    const counterId =
      typeof d.counterAccountId === 'string' && byId.has(d.counterAccountId)
        ? d.counterAccountId
        : null;
    const txKind =
      d.txKind === 'income' || d.txKind === 'transfer' || d.txKind === 'refund'
        ? d.txKind
        : 'expense';
    const amountCents = Math.max(1, Math.round(Number(d.amountCents ?? 0)));
    return {
      txKind: txKind as 'expense' | 'income' | 'transfer' | 'refund',
      merchantName: String(d.merchantName || '未命名交易').slice(0, 120),
      amountCents,
      originalCurrency: String(d.originalCurrency || 'HKD').toUpperCase(),
      originalAmountCents:
        typeof d.originalAmountCents === 'number' ? Math.round(d.originalAmountCents) : null,
      fxRate: typeof d.fxRate === 'number' && d.fxRate > 0 ? d.fxRate : 1,
      accountId: accId,
      accountName: byId.get(accId)?.name ?? '帳戶',
      counterAccountId: counterId,
      counterAccountName: counterId ? (byId.get(counterId)?.name ?? null) : null,
      expenseAccountId: txKind === 'expense' || txKind === 'refund' ? expId : null,
      expenseAccountName:
        txKind === 'expense' || txKind === 'refund'
          ? (expId ? (byId.get(expId)?.name ?? null) : null)
          : null,
      revenueAccountId: null,
      excludeFromBudget: Boolean(d.excludeFromBudget),
      occurredAt: typeof d.occurredAt === 'string' ? d.occurredAt : new Date().toISOString(),
      note: typeof d.note === 'string' ? d.note : null,
    };
  });

  return {
    intent: drafts.length > 0 ? 'entry_draft' : (raw.intent ?? 'qa_answer'),
    answer: raw.answer || (drafts.length > 0 ? '已為你整理好記帳草稿，請確認！' : '完成分析。'),
    drafts,
    requiresConfirmation: drafts.length > 0,
    referencedCycleLabel: summary.cycleLabel,
  };
}

export async function parseReceiptWithByokAi(receiptKey: string): Promise<ReceiptOcrDraftDto> {
  const settings = readByokAiSettingsSync();
  if (!settings) {
    throw new Error(
      '尚未設定個人 AI API Key。請到「設定 → 外觀預算 → 個人 AI 金鑰 (BYOK)」填入免費 Gemini 或 OpenRouter Key 即可使用 AI 讀單！',
    );
  }

  const record = await getLocalReceipt(receiptKey);
  if (!record) {
    throw new Error('本機找不到這張收據圖片，請重新拍攝或上傳');
  }

  const vault = await loadVault();
  const hk = getHkDateParts();
  const categories = vault.accounts
    .filter((a) => a.kind === 'expense' && a.isActive)
    .map((a) => ({ id: a.id, name: a.name }));

  const base64 = await blobToBase64(record.blob);
  const systemPrompt = `你是香港收據 OCR 辨識助手，請精準讀取圖片中的商戶、總金額、幣種與日期，並只輸出一個合法 JSON 物件：
{
  "receiptType": "restaurant" | "supermarket" | "travel" | "general",
  "merchantName": "商戶名稱",
  "occurredAt": "${hk.dateKey}T12:00:00+08:00",
  "originalCurrency": "HKD",
  "originalAmountCents": 6800,
  "suggestedExpenseAccountId": "從可用分類中選最合適的 id",
  "note": "簡短摘要（例如主要菜式或品項）",
  "confidence": "high" | "medium" | "low",
  "warnings": []
}
注意：金額一律以最小貨幣單位整數表示（例如 HK$68.50 = 6850；JPY 1200 = 120000）。`;

  const raw = await callByokJson<{
    receiptType?: 'restaurant' | 'supermarket' | 'travel' | 'general';
    merchantName?: string;
    occurredAt?: string;
    originalCurrency?: string;
    originalAmountCents?: number;
    suggestedExpenseAccountId?: string;
    note?: string | null;
    confidence?: 'high' | 'medium' | 'low';
    warnings?: string[];
  }>(
    settings,
    systemPrompt,
    `可用支出分類清單：${JSON.stringify(categories)}\n請辨識此收據圖片並回傳 JSON。`,
    { mimeType: record.contentType || 'image/jpeg', base64 },
  );

  const cur = (raw.originalCurrency || 'HKD').toUpperCase();
  const fxRate = cur === 'HKD' ? 1 : (DEFAULT_FX_RATES_TO_HKD[cur] ?? 1);
  const origCents = Math.max(1, Math.round(Number(raw.originalAmountCents ?? 0)));
  const amountCents = cur === 'HKD' ? origCents : Math.max(1, Math.round(origCents * fxRate));

  const matchedCat =
    categories.find((c) => c.id === raw.suggestedExpenseAccountId) ??
    categories.find((c) => c.name !== SYSTEM_UNCAT_NAME) ??
    categories[0];

  return {
    receiptKey,
    receiptType: raw.receiptType ?? 'general',
    merchantName: raw.merchantName?.trim() || '收據消費',
    occurredAt: raw.occurredAt || new Date().toISOString(),
    originalCurrency: cur,
    originalAmountCents: origCents,
    fxRate,
    amountCents,
    suggestedExpenseAccountId: matchedCat?.id ?? '',
    suggestedExpenseAccountName: matchedCat?.name ?? SYSTEM_UNCAT_NAME,
    suggestedSplits: [],
    note: raw.note ?? null,
    confidence: raw.confidence ?? 'medium',
    warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
  };
}

export interface ByokPdfStatementRow {
  date: string; // 'YYYY-MM-DD'
  merchantName: string;
  amountCents: number;
  txKind: 'expense' | 'income' | 'refund';
  suggestedExpenseAccountId: string | null;
  note: string | null;
}

export async function parseBankStatementWithByokAi(
  lines: string[],
): Promise<ByokPdfStatementRow[]> {
  const settings = readByokAiSettingsSync();
  if (!settings) {
    throw new Error(
      '尚未設定個人 AI 金鑰（BYOK）。請先到「設定 → 個人 AI 金鑰」填入免費 OpenRouter 或 Gemini Key，或直接使用預設的純本機規則解析。',
    );
  }

  const vault = await loadVault();
  const categories = vault.accounts
    .filter((a) => a.kind === 'expense' && a.isActive)
    .map((a) => ({ id: a.id, name: a.name }));

  // 限制文字長度避免超出 context
  const trimmedText = lines.slice(0, 320).join('\n').slice(0, 18000);

  const systemPrompt = `你是香港銀行及信用卡月結單解析專家。請從以下月結單文字中抽出所有真實交易明細（忽略上期結欠 Previous Balance、總計 Total、最低還款額 Minimum Payment、頁碼、廣告條款），只輸出一個合法 JSON 物件：
{
  "transactions": [
    {
      "date": "2026-12-03",
      "merchantName": "商戶名稱",
      "amountCents": 6400,
      "txKind": "expense" | "income" | "refund",
      "suggestedExpenseAccountId": "從可用分類中選最合適的 id（收入填 null）",
      "note": null
    }
  ]
}
規則：
1. amountCents 必須為正整數港仙（HK$64.00 = 6400）。
2. 信用卡退稅／退款／CR 記入 refund；薪金／轉入記入 income；一般消費記入 expense。`;

  const raw = await callByokJson<{
    transactions?: Array<{
      date?: string;
      merchantName?: string;
      amountCents?: number;
      txKind?: string;
      suggestedExpenseAccountId?: string | null;
      note?: string | null;
    }>;
  }>(
    settings,
    systemPrompt,
    `可用支出分類：${JSON.stringify(categories)}\n\n【月結單文字】\n${trimmedText}`,
  );

  const validCatIds = new Set(categories.map((c) => c.id));
  const out: ByokPdfStatementRow[] = [];
  for (const t of raw.transactions ?? []) {
    const cents = Math.round(Number(t.amountCents ?? 0));
    if (!Number.isFinite(cents) || cents <= 0) continue;
    const date = typeof t.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date)
      ? t.date
      : getHkDateParts().dateKey;
    const txKind: 'expense' | 'income' | 'refund' =
      t.txKind === 'income' || t.txKind === 'refund' ? t.txKind : 'expense';
    out.push({
      date,
      merchantName: String(t.merchantName || '月結單消費').trim().slice(0, 120),
      amountCents: cents,
      txKind,
      suggestedExpenseAccountId:
        txKind === 'expense' && t.suggestedExpenseAccountId && validCatIds.has(t.suggestedExpenseAccountId)
          ? t.suggestedExpenseAccountId
          : null,
      note: typeof t.note === 'string' ? t.note.slice(0, 120) : null,
    });
  }
  return out;
}
