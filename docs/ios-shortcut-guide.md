# 智帳通 LedgerFlow — Apple iOS 捷徑（Shortcuts）自動記帳設定指南

> **用途說明：** 本文件可直接貼給 Apple AI / Siri / 捷徑建置助手作為規格書，或照步驟在 iPhone「捷徑 (Shortcuts)」App 內手動建立「Apple Pay 拍卡自動記帳」自動化流程。
>
> **安全提醒：** 下方 `<YOUR_WEBHOOK_SECRET>` 請自行替換為您部署時設定的密鑰，切勿公開分享您的實際密鑰。

---

## 一、給 AI 助手的完整規格提示詞（可直接複製貼上）

```text
請幫我建立一個 iPhone「捷徑 (Shortcuts)」自動化流程，在每次使用 Apple Pay 交易時自動發送 Webhook 到我的個人記帳系統「智帳通 LedgerFlow」，並在完成後顯示一則系統通知，告知本次消費金額與最新「今日安全可支配額度」。

【觸發條件 Trigger】
- 類型：個人自動化 → 交易（Transaction / Apple Pay）
- 執行方式：立即執行（Run Immediately），關閉「執行時通知」

【HTTP Webhook 規格】
- URL：https://ledgerflow-hk.pages.dev/api/transactions/webhook
- Method：POST
- Headers：
  - Authorization: Bearer <YOUR_WEBHOOK_SECRET>
  - Content-Type: application/json
- Request Body (JSON)：
  - merchantName (Text): 來自交易觸發變數「商戶 (Merchant)」
  - amount (Text): 來自交易觸發變數「金額 (Amount)」（支援 "64"、"$58.50"、"HK$120.00" 等格式，後端自動以整數分計算）
  - accountName (Text): 來自交易觸發變數「卡片或付款方式 (Card or Pass)」

【API 回傳 JSON 結構（v1.1 已附扁平頂層欄位，免再手動 ÷ 100）】
{
  "deduplicated": false,
  "merchant": "譚仔",
  "amountCents": 6400,
  "amountDisplay": "HK$64.00",
  "dailyAllowanceCents": 79953,
  "dailyAllowanceDisplay": "HK$799.53",
  "safeToSpendCents": 2238700,
  "matchedRuleKeyword": "譚仔",
  "entry": {
    "id": "uuid",
    "merchantName": "譚仔",
    "amountCents": 6400,
    "status": "confirmed"
  }
}

【後續動作】
1. 解析回傳的 JSON 為字典（Get Dictionary from Input）。
2. 直接取出頂層欄位 `merchant`、`amountDisplay`、`dailyAllowanceDisplay`（無須手動除以 100，不會再彈出空白通知）。
3. 顯示通知（Show Notification）：
   - 標題：智帳通已入帳
   - 內容：商戶：<merchant>｜金額：<amountDisplay>｜今日安全額度：<dailyAllowanceDisplay>
```

---

## 二、iPhone「捷徑」App 手動建立步驟（繁中 / 英文對照）

### 步驟 1：建立 Apple Pay 交易自動化
1. 開啟 iPhone 內建的 **「捷徑 (Shortcuts)」** App。
2. 點擊底部中間的 **「自動化 (Automation)」**。
3. 點右上角 **`+`**（新增自動化）。
4. 往下滑選擇 **「交易 (Transaction)」**。
5. 選擇您要監聽的 Apple Pay 卡片（可全選或只選常用信用卡／八達通）。
6. 勾選 **「立即執行 (Run Immediately)」**，點右上角 **「下一步 (Next)」**。
7. 點 **「新增空白自動化操作 (New Blank Automation)」**。

---

### 步驟 2：加入 Webhook 傳送動作
1. 在底部搜尋列輸入並加入：**「取得 URL 內容 (Get Contents of URL)」**。
2. 點選 URL 欄位，貼上：
   ```text
   https://ledgerflow-hk.pages.dev/api/transactions/webhook
   ```
3. 點擊該動作右側的 **`>`** 展開進階選項：
   - **方法 (Method)：** 選擇 **`POST`**
   - **標頭 (Headers)：** 點「新增標頭」加入 2 筆：
     | 鍵 (Key) | 值 (Value) |
     | :--- | :--- |
     | `Authorization` | `Bearer <YOUR_WEBHOOK_SECRET>` |
     | `Content-Type` | `application/json` |
   - **請求主體 (Request Body)：** 保持 **`JSON`**，點「新增欄位」加入 3 筆（類型皆選「文字 / Text」）：
     | 鍵 (Key) | 類型 | 值 (Value) |
     | :--- | :--- | :--- |
     | `merchantName` | 文字 (Text) | 點鍵盤上方「捷徑輸入 / 交易變數」→ 選 **商戶 (Merchant)** |
     | `amount` | 文字 (Text) | 選交易變數 **金額 (Amount)** |
     | `accountName` | 文字 (Text) | 選交易變數 **卡片或付款方式 (Card or Pass)** |

> **小提示：** 若您只想要最簡版，做到步驟 2 按「完成」就已經能正常自動記帳！若想在拍卡後 1 秒內看到今日剩餘安全額度通知，請繼續做步驟 3。

---

### 步驟 3（選配）：拍卡後即時通知「今日安全額度」
接在「取得 URL 內容」下方依序加入以下 4 個動作：

1. **「取得字典值 (Get Dictionary Value)」**
   - 動作設為：**取得 `dailyAllowanceCents` 的值**，來源為 **「URL 的內容 (Contents of URL)」**。
2. **「計算 (Calculate)」**
   - 設為：**字典值 `÷` `100`**（把整數分轉為港幣元）。
3. **「四捨五入數字 (Round Number)」**
   - 設為：將 **計算結果** 四捨五入至 **百分位 (Hundredths)**（保留 2 位小數）。
4. **「顯示通知 (Show Notification)」**
   - 內容輸入：
     ```text
     已入帳：[商戶] [金額]
     今日安全額度：HK$[四捨五入的數字]
     ```
   - 展開 `>` 可把標題設為 **`智帳通 LedgerFlow`**。

最後點右上角 **「完成 (Done)」** 即可生效！

---

## 三、進階應用：手動快速記帳捷徑（支援 Siri 語音或桌面一鍵觸發）

除了 Apple Pay 自動觸發，您也可以在「捷徑」分頁另外建一個「一鍵記帳」捷徑，專門用來記 **現金 / PayMe / AlipayHK** 消費：

1. 動作 1：**「要求輸入 (Ask for Input)」**（類型：文字，提示：`商戶名稱？`）
2. 動作 2：**「要求輸入 (Ask for Input)」**（類型：數字，提示：`消費金額 (HK$)？`）
3. 動作 3：**「從列表中選擇 (Choose from List)」**，選項填入：`PayMe`、`AlipayHK`、`八達通`、`現金`、`Mox 信用卡`
4. 動作 4：**「取得 URL 內容 (Get Contents of URL)」**（同上方 POST 設定，將 `merchantName`、`amount`、`accountName` 分別對應步驟 1–3 的結果）
5. 動作 5：**「顯示通知」** 顯示最新今日安全額度。

---

## 四、帳戶名稱對應與自動分類機制說明

- **帳戶自動比對 (`accountName`)：**
  後端會用模糊比對（不分大小寫）匹配您系統中的帳戶名稱（預設包含：`滙豐儲蓄`、`八達通`、`PayMe`、`AlipayHK`、`現金`、`Mox 信用卡`）。
  若 Apple Pay 傳來的卡名（例如 `Mox Card`）未完全一致，建議確保系統帳戶名包含相同關鍵字，或於捷徑中直接將該卡對應的 `accountName` 填為 `Mox 信用卡`。
- **商戶自動分類 (`merchantName`)：**
  - 命中系統內建 90+ 香港商戶字典（如譚仔、大家樂、港鐵、百佳、惠康、DONKI、7-Eleven、Netflix 等）→ 自動歸類並設為 `confirmed`。
  - 未命中 → 暫入「待分類」並標記為 `pending_review`，下次開啟智帳通「待確認」頁一鍵歸類並勾選「記住商戶規則」後，以後就會自動歸類。
- **5 分鐘防重複扣帳：**
  同一帳戶在 5 分鐘內收到相同商戶與相同金額的重複 Webhook，後端會自動去重（回傳 `deduplicated: true`），絕不重複扣款。
