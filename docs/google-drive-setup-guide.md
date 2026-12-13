# 智帳通 LedgerFlow v3.0 — Google 登入 + Google Drive 同步設定指南（2 分鐘完成）

升級至 **v3.0 純 Google Drive 同步版** 後：
- **零 Neon、零 Cloudflare 資料庫、零伺服器月費**（就算 10 萬人用也是 HK$0/月）
- **100% 離線秒開**：所有複式帳本與收據即時儲存在裝置本機 IndexedDB，登入 Google 後自動同步至每位用戶自己的 Google Drive 隱藏空間（`appDataFolder`）
- **BYOK 個人 AI（選填）**：純手動記帳永久免費；想用 AI 廣東話記帳或收據讀單時，用戶可自行於設定頁貼入免費的 OpenRouter（香港免 VPN）或 Google Gemini API Key。

---

## 第一步（可選）：如你原本在 Neon 有舊資料，先做一次 JSON 備份

> 若你是全新開始使用，直接跳去第二步。

1. 在移除 Cloudflare Access 之前，先從舊版介面進入 **設定 → 外觀預算 → 資料備份、還原與維護**。
2. 選擇範圍「**全部**」，點 **「完整 JSON 備份」** 下載 `.json` 檔。
3. 稍後升級至 v3.0 並登入 Google 後，到同一位置點 **「從完整 JSON 備份一鍵還原」**，即可把所有帳戶、歷史流水、預算信封、儲蓄罐與 AA 待收款一鍵匯入你的 Google Drive 雲端帳本！

---

## 第二步：免費取得 Google OAuth Client ID（只需 2 分鐘，無須綁定信用卡）

1. 前往 [Google Cloud Console](https://console.cloud.google.com/)，點左上角建立新專案（例如 `LedgerFlow`）。
2. 啟用 **Google Drive API**：
   - 頂部搜尋列輸入 `Google Drive API` → 點 **啟用（Enable）**。
3. 設定 **OAuth 同意畫面（OAuth consent screen / Google Auth Platform）**：
   - User Type 選 **外部（External）**，填寫 App 名稱 `智帳通 LedgerFlow` 與你的聯絡電郵，一路儲存即可。
   - **Data Access / Scopes**：加入 `.../auth/drive.appdata`（只允許存取 App 專屬隱藏空間，看不到用戶 Drive 內其他檔案）。
   - **Audience / 測試使用者**：在未送審前，先加入你自己及想分享的親友 Gmail（或日後將發佈狀態切為「正式版 Production」開放給所有 Google 用戶）。
4. 建立 **OAuth 2.0 用戶端 ID（Credentials → Create Credentials → OAuth client ID）**：
   - Application type 選 **Web application（網頁應用程式）**。
   - **Authorized JavaScript origins（已授權的 JavaScript 來源）** 加入以下網址（按你實際網址調整）：
     - `https://ledgerflow-hk.pages.dev`
     - `http://localhost:5173`（方便本機開發測試）
   - 點 **Create**，複製產生的 **Client ID**（格式：`xxxxxxxxxxxx-xxxxxxxxxxxxxxxx.apps.googleusercontent.com`）。

### 如何把 Client ID 套用到智帳通？

以下兩種方式任選其一（建議方式 A 給公開所有用戶）：

- **方式 A（推薦 · 所有用戶免填直接登入）**：
  1. 登入 Cloudflare Dashboard → **Workers & Pages** → **`ledgerflow-hk`** → **Settings** → **Environment variables**。
  2. 新增變數：`VITE_GOOGLE_CLIENT_ID` = 你的 Client ID（Production 環境）。
  3. 重新部署一次前端（或在專案根目錄執行 `VITE_GOOGLE_CLIENT_ID=你的ID npm run build --workspace=@ledgerflow/web` 後再 deploy）。
- **方式 B（免重新部署 · 立即測試）**：
  - 打開 `https://ledgerflow-hk.pages.dev` → 在歡迎頁或 **設定 → Google Drive 私人雲端同步 → Client ID** 直接貼上你的 Client ID，點「使用 Google 登入並同步」即可馬上啟用！

---

## 第三步：移除 Cloudflare Access，讓所有用戶直接打開網址用 Google 登入

由於 v3.0 已不再依賴 Cloudflare Access 保護後端 API，你可以直接開放公開網址：

1. 前往 **Cloudflare One（Zero Trust）→ Access controls → Applications**。
2. 刪除針對 `ledgerflow-hk.pages.dev` 的 Access 規則（如 `ledgerflow-api - Cloudflare Workers`）。
3. 之後任何用戶打開 `https://ledgerflow-hk.pages.dev`（並可於 Safari / Chrome 加入主畫面），都會直接看到乾淨的「**使用 Google 登入並同步**」畫面，無須任何帳號審批或 Cloudflare 登入，且 iOS 主畫面 PWA 在港鐵隧道中也能 **100% 離線秒開**！
