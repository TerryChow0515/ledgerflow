# 智帳通 LedgerFlow — iPhone 原生 App (HK$0 免 Mac) 安裝與配對指南

本指南協助你在 **只有 Windows 電腦、HK$0 免費 Apple ID** 的情況下，將「智帳通 LedgerFlow」打包成真正原生 iPhone App（`.ipa`），徹底突破純瀏覽器／PWA 的硬性限制：

- **100% 離線秒開**：所有介面檔案直接內嵌於 iPhone App 內，地鐵無訊號冷啟動絕不出現 `ERR_INTERNET_DISCONNECTED`。
- **原生 Face ID / 安全密碼鎖**：開啟 App 或離開背景逾 60 秒自動要求 Face ID / Touch ID 解鎖。
- **原生離線本地通知**：即使無網路或關閉 App，每日 09:00 與信用卡臨近到期仍準時提醒。
- **原生相機與離線收據**：直接呼叫 iOS 相機／相簿自動轉 JPEG，無訊號拍攝收據先存 IndexedDB，回網自動上傳同步。
- **256-bit 獨立安全配對權杖**：直連 Cloudflare Worker API，不再受 Cloudflare Access 網頁 302 跳轉與 Cookie 過期清空表單困擾，隨時可於網頁端一鍵撤銷。

---

## 第一步：用免費 GitHub Actions 雲端編譯 `.ipa`（只需 3 分鐘，無需 Mac）

1. 在 GitHub 建立一個**私人倉庫（Private Repository）**（例如 `ledgerflow`），將本專案推送上去（`.gitignore` 已自動排除 `.env`、`.env.local`、`.neon`、`.dev.vars` 等機密檔案，**切勿**手動上傳任何機密檔案）。
2. 在 GitHub 倉庫頂部點選 **Actions** 分頁 → 左側選擇 **Build iOS Native App (.ipa)** → 點擊右上角 **Run workflow**。
3. 等待約 3–5 分鐘編譯完成後，於執行結果底部 **Artifacts** 下載 **`LedgerFlow-iOS-unsigned-ipa`**，解壓取得 **`LedgerFlow-iOS-unsigned.ipa`**。

---

## 第二步：將 `.ipa` 免費安裝到 iPhone

### 方案 A（推薦）：SideStore（安裝一次後，iPhone 連 Wi-Fi 自動續簽，不用再插電腦）
1. 在 Windows 依 [SideStore 官方文件](https://sidestore.io/) 首次用 USB 裝好 SideStore 與 WireGuard（只需做一次）。
2. 將 `LedgerFlow-iOS-unsigned.ipa` 傳到 iPhone「檔案（Files）」。
3. 開啟 iPhone 的 **SideStore** → 點左上角 **`+`** → 選擇 `LedgerFlow-iOS-unsigned.ipa` 即可自動以免費 Apple ID 簽署安裝。
4. 之後每 7 日在 iPhone 連 Wi-Fi 開啟 SideStore 點一下 **Refresh All**（或用 iOS 捷徑設定每週自動續簽），永久免費使用。

### 方案 B：Sideloadly（Windows 最快上手）
1. 在 Windows 下載並開啟 [Sideloadly](https://sideloadly.io/)，用 USB 連接 iPhone。
2. 將 `LedgerFlow-iOS-unsigned.ipa` 拖入 Sideloadly，輸入你的免費 Apple ID 後按 **Start**。
3. 首次安裝後在 iPhone 前往：**設定 → 一般 → VPN 與裝置管理** → 信任你的 Apple ID 憑證即可開啟「智帳通」。

---

## 第三步：Cloudflare Zero Trust 一次性放行設定（重要，只需 1 分鐘）

因為 `ledgerflow-api.terry-hk-app.workers.dev` 目前在邊緣層同樣掛有 Cloudflare Access 網頁 302 登入攔截，而原生 iPhone App 係以 **256-bit 獨立裝置權杖（`Authorization: Bearer lf_dev_...`）** 驗證、唔會帶瀏覽器 Cookie，首次配對原生 App 前請在 Cloudflare Zero Trust 後台完成兩步：

1. **開啟 Worker 端完整 RS256 JWKS 簽章驗證**（確保後端嚴格驗證所有瀏覽器 JWT）：
   在 `apps/api` 設定 `CF_ACCESS_TEAM_DOMAIN`（`royal-wildflower-9c3a.cloudflareaccess.com`）與 `CF_ACCESS_AUD`（從 Cloudflare Access Application 複製 Application Audience Tag）。
2. **為 Worker API 新增 Bypass 規則**：
   在 Cloudflare Zero Trust → **Access → Applications**，為 `ledgerflow-api.terry-hk-app.workers.dev` 的路徑 `/api/*` 設定 **Bypass** 規則（網頁主站 `ledgerflow-hk.pages.dev` 維持原有 Zero Trust 登入保護不變）。之後所有原生 App 請求都會由 Worker 內建的 256-bit `device_tokens` 雜湊比對嚴格驗證（無權杖或已撤銷權杖一律回傳 `401`）。

---

## 第四步：10 秒安全配對原生 App

1. 用電腦或 Safari 打開網頁版 **`https://ledgerflow-hk.pages.dev`**（透過 Cloudflare Access 登入）。
2. 進入底部 **設定 → 外觀預算 → 原生 iOS App 裝置配對**。
3. 輸入裝置名稱（例如 `我的 iPhone`）並點 **「產生配對碼」**，再按 **「複製配對碼」**（格式為 `LFP1:...`，僅顯示一次）。
4. 打開 iPhone 上的「智帳通」原生 App，將配對碼貼入欄位並按 **「完成配對並進入智帳通」** 即大功告成！

> 如日後更換手機或遺失裝置，隨時可回網頁版設定頁點 **「撤銷」**，該手機權杖會即時失效。

---

## 同時享受：Safari 主畫面 PWA 真背景推播（Web Push + Worker Cron）

即使暫未安裝 `.ipa`，只要你將 `https://ledgerflow-hk.pages.dev` 透過 Safari「分享 → 加入主畫面」，打開主畫面圖示後前往：
**設定 → 外觀預算 → 背景推播通知（Web Push + Cron）→ 立即啟用背景推播**

Cloudflare Worker 每日香港時間 **09:00 AM** 會自動檢查到期固定開支、信用卡還款日、待確認收件匣與 AA 待收款，並直接透過加密 Web Push 推送到你的 iPhone 鎖定畫面（完全不需要保持網頁開啟）。
