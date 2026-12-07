# 智帳通 LedgerFlow（Phase 1 核心可用版 MVP）

專為香港日常支付場景（Apple Pay / 八達通 / PayMe / AlipayHK / 信用卡 / AA 夾錢）打造的 **HK$0 / 月維護費** 複式記帳 PWA 系統。

- **前端 PWA (`apps/web`)：** React + TypeScript + Vite + Tailwind CSS + `vite-plugin-pwa`（支援 iPhone 加入主畫面全螢幕運作與 Safe Area 適配，保留未來以 Capacitor 打包 iOS App 的純前端 SPA 架構）。
- **後端 API (`apps/api`)：** TypeScript + Hono（可部署至 Cloudflare Workers 無冷啟動，亦支援本機 Node.js 開發）。
- **資料庫 (`apps/api/db`)：** PostgreSQL / Neon Serverless（`@neondatabase/serverless`），Phase 1 已完整建立前瞻性 7 張表結構（預留拆單、多幣別外幣與 Cloudflare R2 收據欄位），所有金額嚴格採用整數「分 / 仙」（`BIGINT` cents）。
- **共用核心 (`packages/shared`)：** 純整數分/仙轉換與格式化、`Asia/Hong_Kong` 帳期與出糧日演算法、商戶正規化與 Zod 驗證 Schema。

---

## 1. Windows 本地快速啟動（零設定即時體驗）

前置需求：**Node.js 20+**（建議 v22/v24）與 **npm**。

在 Windows PowerShell 執行：

```powershell
cd c:\Users\User\Desktop\ledgerflow

# 1. 安裝 Monorepo 依賴
npm install

# 2. 複製環境變數範本（預設啟用 USE_PGLITE=true 與 DEV_BYPASS_AUTH=true，無須先設定 Neon 即可本機體驗）
Copy-Item .env.example .env

# 3. 建置共用模組
npm run build --workspace=@ledgerflow/shared

# 4. 同時啟動 API (http://localhost:8787) 與 PWA 前端 (http://localhost:5173)
npm run dev
```

開啟瀏覽器前往 `http://localhost:5173` 即可使用（首次啟動 PGlite 模式會自動建表並匯入香港預設帳戶、信封與 90 個香港商戶規則）。

---

## 2. 連接 Neon Serverless PostgreSQL（正式資料庫建表與 Seed）

1. 前往 [Neon](https://neon.tech) 建立免費 PostgreSQL 專案，取得連線字串（`DATABASE_URL`）。
2. 編輯 `.env`：
   ```env
   DATABASE_URL=postgresql://<user>:<password>@<host>/<db>?sslmode=require
   USE_PGLITE=false
   WEBHOOK_SECRET=<自訂高強度隨機字串>
   DEV_BYPASS_AUTH=true
   ```
3. 執行建表與香港預設資料初始化：
   ```powershell
   npm run db:migrate
   npm run db:seed
   ```
   > `db:seed` 具備冪等性（重複執行不會產生重複資料），會自動建立滙豐儲蓄、八達通、PayMe、AlipayHK、現金、Mox 信用卡、當月信封預算、固定訂閱範例，以及超過 85 個香港高頻商戶自動分類規則。

---

## 3. 執行 Phase 1 驗收測試與建置檢查

```powershell
# 執行自動化驗收測試（涵蓋 SPEC 第 7 節全部 5 項驗收情境）
npm test

# 全專案 TypeScript 型別檢查
npm run typecheck

# 正式建置 shared + api + web PWA (含 manifest.webmanifest 與 Service Worker)
npm run build
```

若您已啟動本機 API（`npm run dev:api`），亦可執行 Windows PowerShell 實機端到端測試腳本：

```powershell
.\scripts\verify-api.ps1 -BaseUrl "http://localhost:8787" -WebhookSecret "replace-with-a-strong-random-secret"
```

---

## 4. Cloudflare 零月費生產環境部署

### 4.1 部署後端 API（Cloudflare Workers）

```powershell
cd c:\Users\User\Desktop\ledgerflow\apps\api

# 登入 Cloudflare
npx wrangler login

# 寫入生產環境機密變數（切勿提交至 Git）
npx wrangler secret put DATABASE_URL
npx wrangler secret put WEBHOOK_SECRET

# 部署至 Cloudflare Workers
npx wrangler deploy
```

> `apps/api/wrangler.toml` 預設已設定 `DEV_BYPASS_AUTH = "false"`，生產環境會強制驗證 Cloudflare Access。

### 4.2 部署前端 PWA（Cloudflare Pages）

1. 在 Cloudflare Pages 連接此專案，或本機執行 `npm run build` 後部署 `apps/web/dist`：
   - **Build command:** `npm run build`
   - **Build output directory:** `apps/web/dist`
   - **環境變數：** 若前端與 API 分開網域，設定 `VITE_API_BASE_URL=https://ledgerflow-api.<your-subdomain>.workers.dev`（建議將 `/api/*` 掛載在同網域路由下以最佳化 Cloudflare Access 體驗）。

### 4.3 設定 Cloudflare Access (Zero Trust) 保安規則

1. 在 Cloudflare Zero Trust → Access → Applications 建立 Self-hosted App，保護您的主網域（例如 `ledger.yourdomain.com`），登入方式選 Email OTP 或 Google。
2. 新增一條 **Bypass Policy**，路徑精準指定為 `/api/transactions/webhook`，僅放行 iOS 捷徑請求（後端會嚴格驗證 `Authorization: Bearer <WEBHOOK_SECRET>`）。
3. 其餘所有頁面與 `/api/*` 端點均由 Cloudflare Access 邊緣層把關。

---

## 5. iPhone Apple Pay 自動入帳（iOS 捷徑設定）

1. 開啟 iPhone 內建「**捷徑 (Shortcuts)**」App →「自動化」→「+」→ 選擇「**交易 (Transaction)**」。
2. 勾選「立即執行」，新增動作「**取得 URL 內容 (Get Contents of URL)**」：
   - **URL：** `https://<你的網域>/api/transactions/webhook`
   - **方法：** `POST`
   - **標頭 (Headers)：**
     - `Authorization`: `Bearer <你的 WEBHOOK_SECRET>`
     - `Content-Type`: `application/json`
   - **請求主體 (JSON)：**
     ```json
     {
       "merchantName": "<捷徑變數：商戶>",
       "amount": "<捷徑變數：金額>",
       "accountName": "<捷徑變數：卡片或付款方式>"
     }
     ```
3. （選配）新增「顯示通知」動作，顯示回傳 JSON 中的 `dailyAllowanceCents`（除以 100），拍卡後 1 秒內即看到今日剩餘安全額度！
4. 在 Safari 開啟您的 PWA 網址 → 分享 →「**加入主畫面**」，即可享有原生 App 級全螢幕體驗。
