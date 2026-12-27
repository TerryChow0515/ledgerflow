# 智帳通 LedgerFlow — 全新 AI 接管指南（Handover Guide）

> **規則單一來源**：日常開發規則、Token 節流協議與情境指標已遷移至 [AGENTS.md](./AGENTS.md) 與 `docs/agents/`（[architecture.md](./docs/agents/architecture.md)、[release-checklist.md](./docs/agents/release-checklist.md)）。本文件保留作歷史架構背景與 Google Cloud（`ledgerflow-517615`）設定參考，版本號與測試數請直接以根目錄 `package.json` 與 `npm test` 為準。

> **給接手的 AI 助手**：請在修改任何程式碼前先完整閱讀本文件。本專案已演進至 **v8.4**，為 **100% 零後端、零 Neon、零 Cloudflare** 的本機優先（Local-First）複式記帳 PWA 與 Capacitor iOS App。請以**簡潔香港繁體中文**與用戶溝通。

---

## 1. 專案基本資料與現況

- **專案名稱**：智帳通 LedgerFlow（當前版本：**v8.4**，iOS `MARKETING_VERSION = 8.4` / `CURRENT_PROJECT_VERSION = 52`）
- **唯一正式本機路徑**：`C:\Users\User\Desktop\ledgerflow`
- **GitHub 倉庫**：`https://github.com/TerryChow0515/ledgerflow`（分支：`main`，Public）
- **線上正式網址（GitHub Pages）**：`https://terrychow0515.github.io/ledgerflow/`
- **開發者環境**：Windows（Shell 為 **Windows PowerShell 5.1**，注意**不可使用 `&&` / `||`**，需使用 `;` 並檢查 `$LASTEXITCODE`）
- **架構定位**：
  - **零後端伺服器／零集中式資料庫**：已徹底移除早期 `apps/api`、Neon Postgres、Cloudflare Workers / Access / Pages。
  - **資料儲存**：全部帳本、交易、帳戶、預算、固定帳單、儲蓄池、收據圖片以純整數「港仙（cents）」儲存在用戶本機 **IndexedDB**（`apps/web/src/lib/local-engine/`），免登入即可使用。
  - **跨裝置同步**：用戶可選登入個人 **Google 帳號**，透過 Google Identity Services（GIS）與 Google Drive API 將資料同步至用戶個人 Google Drive 隱藏應用程式空間（`appDataFolder`；以 HTTPS 傳輸並受 Google 帳戶保護；可選啟用端對端加密（AES-256-GCM + 同步密碼，密碼無法找回），未啟用時內容對 Google 帳戶持有人可讀），並內建實體級無損衝突合併。
  - **AI 功能（BYOK）**：用戶自備個人 Gemini / OpenRouter / OpenAI 相容 API Key（存於本機），由瀏覽器直連 AI 服務商；未填 Key 時，粵語語音記帳、PDF 銀行月結單解析與 AI 財務月報均提供 100% 離線本機版本。

---

## 2. 專案目錄與核心檔案地圖

Monorepo 僅保留兩個 Workspace（見根目錄 `package.json`）：`packages/shared` 與 `apps/web`。

### `packages/shared/src/`（共用核心）
- `types.ts`：所有 DTO 型別定義（`AccountDto`, `JournalEntryDto`, `DashboardSummaryDto`, `LedgerResponseDto`, `AnalyticsResponseDto` 等）
- `schemas.ts`：Zod 驗證 Schema（交易、批次操作、帳戶、設定、CSV/JSON 還原）
- `money.ts` / `cycle.ts`：`Asia/Hong_Kong` 出糧週期演算法（預設每月 7 號）與整數港仙格式化／解析
- `fx.ts`：支援幣種（HKD, JPY, CNY, USD, TWD, GBP, EUR, KRW, THB, SGD, AUD, CAD）與整數分匯率換算

### `apps/web/src/`（前端 PWA & Capacitor iOS）
- **入口與分頁**：
  - `App.tsx`：主框架、頂欄、底欄、Modal 管理、捷徑 URL（`?auto=1` / `?action=...`）處理、App 安全鎖整合
  - `pages/DashboardPage.tsx`：總覽（每日安全可支配 Safe-to-Spend、一鍵快速記帳列、預算信封、心願儲蓄池、AA 待收款、定期/信用卡/保養期提醒）
  - `pages/LedgerPage.tsx`：帳本（深度搜尋＋快篩膠囊＋即時統計條、交易列表、帳戶管理、消費熱力圖）
  - `pages/AnalyticsPage.tsx`：報表（本週期＋**AI 財務月報**、**30 日現金流預測＋財務健康評分**、年度總結、**外幣戶口匯兌損益＋標籤外幣**）
  - `pages/ReviewPage.tsx`：待確認交易佇列與一鍵商戶歸類
  - `pages/SettingsPage.tsx`：Bento 設定中心（多帳本、分類、預算週期、香港信用卡回贈、情侶/家庭對數單、固定收支、商戶規則、語音記帳、Apple Pay 捷徑、最近刪除、保養期、備份還原、外觀主題、Google Drive 同步與 BYOK AI）
- **本機複式帳本引擎（`apps/web/src/lib/local-engine/`）**：
  - `vault-store.ts`：IndexedDB 單例連線池、`runVaultTransaction` 序列化互斥鎖、多帳本隔離、收據 Blob 儲存、`LedgerVaultData` 結構（含 `cardRewardRules`、`assetMeta`、`warranties`、`trashedEntries`）
  - `vault-core.ts`：所有 CRUD、雙向借貸分錄寫入、拆帳與轉帳保護、定期存款一鍵本息結算、帳戶/分類管理
  - `vault-analytics.ts`：Dashboard Safe-to-Spend、連續記帳天數、週期與年度報表、帳本深度篩選與 `filteredSummary`
  - `vault-data.ts`：即時匯率（`open.er-api.com`＋6 小時快取＋離線回退）、CSV/JSON 匯出與原子還原、孤立收據清理
- **核心業務模組（`apps/web/src/lib/`）**：
  - `api.ts`：前端統一呼叫門面（全走本機引擎＋收據 ObjectURL 清理）
  - `google-drive.ts`：Google OAuth 登入、`appDataFolder` 多帳本同步、`mergeDivergentVaults()` 無損合併、403 友善錯誤解析、可選端對端加密流程（啟用／解鎖／停用／清空重設）
  - `drive-e2ee.ts`：同步加密核心（PBKDF2-SHA256 600k → AES-256-GCM，檔名作 AAD；金鑰以不可匯出 CryptoKey 存 IndexedDB；雲端 `ledgerflow-e2ee-meta-v1.json` 只存 salt 與密碼驗證密文）
  - `hk-card-rewards.ts` / `card-rewards-io.ts`：7 張香港主流信用卡回贈預設、整數 bps 計算、月度上限追蹤、記帳智能薦卡與自訂規則 JSON 匯出／匯入（卡名與分類名配對）
  - `installment-plans.ts` / `SettingsInstallmentsPanel.tsx`：信用卡免息分期管家（精準港仙拆分、進度條、一鍵扣減一期入帳並整合至 30 日現金流預測與 Drive/JSON 同步）
  - `subscription-radar.ts`：固定訂閱與分期年化成本雷達（每月固定承擔、×12 年化估算、加價提醒與本月繳費進度）
  - `CycleComparisonCard.tsx`：報表頁「與上期分類增減對比」與本週期預算達標率回顧
  - `hk-tax-estimator.ts` / `SettingsHkTaxPanel.tsx`：香港薪俸稅與扣稅三寶估算器（自動掃描課稅年度收入與扣稅支出、對比累進稅率與兩級標準稅率、一鍵建立交稅儲蓄池）
  - `vault-health.ts` / `VaultHealthCard.tsx`：本機複式帳本借貸試算平衡、帳戶餘額偏差與孤立收據體檢與一鍵修復工具
  - `TopMerchantsCard.tsx` / `AssetAllocationBar.tsx`：報表高頻商戶消費排行榜（點擊直達帳本搜尋）、帳本淨資產配置分佈條與負債資產比、常用香港家用／扣稅快捷標籤
  - `spending-anomalies.ts` / `SpendingAnomalyCard.tsx`（v4.3）：本機消費異常與重複扣款雷達（48 小時重複扣款、分類飆升 >50%、單筆大額異常，點擊直達帳本）
  - `financial-freedom.ts` / `EmergencyFireCard.tsx`（v4.3）：緊急備用金可撐月數（3/6/12 個月水位）與 4%/3.5% FIRE 財務自由進度及估算達標年數
  - `card-grace-period.ts`（v4.3）：信用卡今日最長免息還款期計算與快速記帳／帳本卡片推薦標籤
  - `asset-portfolio.ts` / `BatchMarketValueModal.tsx`：定期存款 Actual/365 利息計算與到期預警、股票/MPF 未實現盈虧及批量更新市值（支援一鍵百分比調整）
  - `fx-portfolio.ts`：多幣別外幣戶口即時港幣估值與未實現匯兌損益（含按匯率更新帳面）
  - `cashflow-forecast.ts`：未來 30 日流動資金預測曲線與 0–100 財務健康評分
  - `shared-settlement.ts`：情侶／家庭月結對數分攤計算與 WhatsApp 分享文字
  - `ai-monthly-report.ts` / `monthly-pdf-report.ts` / `pdf-writer.ts`：AI 財務月報生成器（有 BYOK Key 呼叫 AI，無 Key 自動執行離線粵語體檢）與本機純前端月度財務總結 PDF 匯出（支援隱藏金額版本）
  - `byok-ai.ts`：個人 AI 金鑰（Gemini / OpenRouter / 自訂 HTTPS OpenAI 相容端點）對話、收據 OCR 與 PDF 解析；原生 App 的 API Key 存於 Keychain（`native.ts` 的 `nativeSecrets`），設定 JSON 只留 `keychain: true`，舊版明文金鑰啟動時自動搬入 Keychain
  - `shortcut-auto-entry.ts`：零伺服器 iOS 捷徑入帳（本機安全 `token` 防注入，支援 `&preset=` 與 `&category=`）
  - `app-lock.ts`：PBKDF2-HMAC-SHA256（新密碼 600k 次迭代，舊版自動升級）PIN 鎖、錯誤退避鎖定、背景自動上鎖與原生 Face ID
  - `local-crypto.ts` / `local-data-encryption.ts`：可選的本機靜態加密（隨機 DEK 以 PIN 衍生金鑰 PBKDF2 600k → AES-256-GCM 包裹；DEK 只存記憶體；加密 IndexedDB 帳本、localStorage 備援副本與收據；啟動時 `hydrateLocalCryptConfig()` 必須最先執行，鎖定時 `loadVault()` 拋 `LOCAL_DATA_LOCKED`、絕不以空帳本覆寫；原生 Face ID 解鎖時由 Keychain 取回 PIN）。注意：任何新增的直接讀寫 `vault`／`receipts` IndexedDB store 的程式碼都必須經 `vault-store.ts` 的編解碼函式
  - `pdf-statement.ts` / `voice.ts`：100% 離線 PDF 月結單解析與本機粵語語音記帳
  - `ui-mode.ts`（v4.4）：精簡模式（預設）／專業模式一鍵切換，實作漸進式揭露（設定頁收合進階工具箱、總覽隱藏空白選用列、報表頁 AI 月報與 PDF 改為雙膠囊按需展開、0 異常自動隱藏雷達、FIRE 移至年度分頁、快速記帳合併單一推薦橫幅）
  - `pwa-preload-guard.ts` / `merchant-history-suggest.ts`（v4.5）：PWA 更新期 `vite:preloadError` 60 秒防循環自動恢復、本機商戶歷史智能預選常用分類與付款戶口、桌面／iPad 快捷鍵（`N` / `Cmd+K` / `V`）與 5.5 秒入帳一鍵復原
  - `native.ts` / `theme.ts` / `notifications.ts` / `privacy.ts`：Capacitor 原生橋接、主題配色、通知與私隱遮罩
- **重要共用 UI 元件**：
  - `components/ModalSheet.tsx`：所有彈窗基底，使用 `React.createPortal(..., document.body)` 於 `z-[80]` 渲染（避免被 `animate-tab-enter` 堆疊上下文遮擋）
- **自動化部署（`.github/workflows/`）**：
  - `deploy-pages.yml`：推送 `main` 自動以 `VITE_BASE_PATH=/ledgerflow/` 建置並部署至 GitHub Pages
  - `build-ios-ipa.yml`：推送 `main` 自動於 `macos-15` 編譯未簽署 `LedgerFlow-iOS-unsigned.ipa`（供 iloader / SideStore 側載）

---

## 3. 不可違反的工程鐵律（開發前必讀）

1. **純整數金額（Cents-Only Double-Entry）**：
   - 所有帳本金額必須以**港幣整數分（cents）**與借貸平衡分錄運作，嚴禁使用浮點數做帳本加減；回贈率與年利率使用整數基點（`bps`，如 `400` = `4.00%`）。
   - 非流動資產（`time_deposit`、`investment`、`mpf`）計入「總淨資產」，**絕不可污染 Safe-to-Spend 流動資金**。
2. **修改 `packages/shared` 後必先建置**：
   - 凡修改 `packages/shared/src/*`，**必須先執行 `npm run build --workspace=@ledgerflow/shared`**，否則 `apps/web` 的 `typecheck` 會讀到舊的 `.d.ts`。
3. **Apple HIG 色彩規範（嚴格零違規）**：
   - `apps/web/src` 內**嚴禁使用任何 Tailwind `emerald-*` 或 `slate-*` class**。
   - 一律使用 Apple HIG 系統色（如藍 `#007AFF`/`#0A84FF`、綠 `#34C759`/`#30D158`、紅 `#FF3B30`/`#FF453A`、橙 `#FF9500`/`#FF9F0A`、紫 `#5856D6`/`#5E5CE6`、灰 `#1D1D1F`/`#6E6E73`/`#8E8E93`/`#F2F2F7`/`#1C1C1E`/`#2C2C2E`）。
4. **GitHub Pages 子路徑相容（`/ledgerflow/`）**：
   - `apps/web/vite.config.ts` 透過 `VITE_BASE_PATH` 切換部署路徑（GitHub Pages 為 `/ledgerflow/`、本地為 `/`、Capacitor 原生為 `./`）。
   - 所有靜態檔連結（`privacy.html`、`terms.html`、`icon-192.png`、捷徑 URL）**必須使用 `import.meta.env.BASE_URL` 或相對路徑**，切勿硬編碼 `/` 開頭路徑。
   - `apps/web/src/sw.ts` 需維持基於 `self.registration.scope` 的離線快取查詢；`vite.config.ts` 需保留 `globPatterns` 包含 `mjs` 與 `4 MiB` 上限，確保離線 PDF 解析 Worker（`pdf.worker.min-*.mjs`）納入快取。
5. **彈窗必須使用 `ModalSheet`**：
   - 新增任何 Modal / Sheet 必須包在 `ModalSheet` 內，確保透過 `document.body` Portal 顯示在頂欄、FAB 與底部導覽列之上。
6. **私隱與安全紅線**：
   - **切勿提交任何 `.env`、API Key、Secret 或 Token 至 Git**（Google OAuth Web Client ID 屬公開前端識別碼除外）。
   - 保持 100% 零後端原則，切勿重新引入 Neon、Cloudflare Workers/Access 或任何集中式伺服器。
   - 所有 iOS 捷徑 `?auto=1` 自動入帳必須保留本機 `token` 驗證（無 token 時僅開確認視窗，不靜默入帳）。

---

## 4. 開發、驗證與發佈 SOP

所有指令於 `C:\Users\User\Desktop\ledgerflow` 執行（PowerShell 5.1 語法）：

```powershell
# 1. 本地開發（http://localhost:5173）
npm run dev

# 2. 修改 shared 後建置
npm run build --workspace=@ledgerflow/shared

# 3. TypeScript 類型檢查（shared + web）
npm run typecheck

# 4. Apple HIG 色彩稽核（必須輸出 0 筆）
Get-ChildItem -Path apps\web\src -Recurse -File | Select-String -Pattern '\b(emerald|slate)-'

# 5. 本機複式帳本引擎單元測試（Vitest，現有 9 個完整回歸測試群組）
npm test

# 6. 模擬 GitHub Pages 子路徑正式建置
$env:VITE_BASE_PATH = '/ledgerflow/'; npm run build

# 7. 提交並推送至 GitHub（自動觸發 GitHub Pages 與 iOS .ipa 編譯）
git add -A; git commit -m "feat(...): ..."; git push origin main
```

**上線後建議檢查**：
- 檢查 GitHub Actions（`Deploy PWA to GitHub Pages` 與 `Build iOS Native App (.ipa)`）變綠燈。
- 以 **390×844 手機視窗**實測 `https://terrychow0515.github.io/ledgerflow/`（注意 Workbox SW 快取，必要時硬重新整理），確認 0 Console Error、0 404 與無排版重疊。

---

## 5. 外部雲端設定現況與可選後續工作

### 外部設定現況
- **Google Cloud 專案**：`ledgerflow-517615`
  - OAuth 用戶端：`LedgerFlow Web`（已授權 JavaScript 來源包含 `https://terrychow0515.github.io` 與 `http://localhost:5173`）
  - **Google Drive API**：已啟用
  - **OAuth 同意畫面狀態**：目前為 **Testing（測試中）**，已加入用戶本人 Gmail 作測試員
- **舊服務狀態**：倉庫已完全移除 Neon 與 Cloudflare；用戶可自行在 Neon Console 與 Cloudflare Dashboard 手動刪除舊專案，不影響現有系統。
- **iOS 安裝現況**：用戶同時使用 Safari PWA「加入主畫面」及 Windows `iloader` 側載 GitHub Actions 編譯的 `.ipa`。

### 可選後續事項（視用戶需求推進）
1. **Google OAuth 發布為 Production（正式版）**：於 Google Auth Platform 更新「品牌」連結至 `https://terrychow0515.github.io/ledgerflow/`、`.../privacy.html`、`.../terms.html`，再於「目標對象」點擊「發布應用程式」，即可消除登入時的「未經 Google 驗證」警告並讓親友直接使用。
2. **後續功能方向（v3.8+ 參考）**：
   - 更多香港信用卡／電子錢包回贈規則自訂匯入匯出
   - 支援自訂預算報表 PDF 匯出（月度財務總結報告）
   - 股票／ETF 代號即時報價更新（免付費公開 API 或手動一鍵批量更新市值）
   - iOS 原生 Widget / Siri App Intents 整合
