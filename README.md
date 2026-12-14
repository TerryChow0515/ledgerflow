# 智帳通 LedgerFlow v3.7（零伺服器本機優先版）

專為香港日常支付與理財場景（Apple Pay / 八達通 / PayMe / AlipayHK / 信用卡回贈 / 定期存款 / 多幣別外幣 / 情侶家庭對數）打造的 **HK$0 月費・100% 零後端伺服器** 複式記帳 PWA 與 Capacitor iOS App。

## 架構特色（零資料庫・無須 Neon / Cloudflare Workers）

- **前端 PWA & 原生 iOS (`apps/web`)**：React + TypeScript + Vite + Tailwind CSS + Workbox PWA + Capacitor iOS（支援原生 Face ID 安全鎖、離線 PDF 月結單解析與本機粵語語音記帳）。
- **本機複式帳本引擎 (`apps/web/src/lib/local-engine`)**：所有交易、帳戶、預算、固定帳單、儲蓄池與收據原圖均以純整數「港仙」儲存於本機 IndexedDB，免登入即可即時使用。
- **個人雲端同步 (`Google Drive appDataFolder`)**：用戶登入自己 Google 帳號後，帳本與收據透過 HTTPS 同步至用戶個人 Google Drive 隱藏應用程式空間（受 Google 帳戶保護；可選啟用端對端加密 AES-256-GCM，同步密碼無法找回），支援無損實體級衝突合併，開發者無須維護任何後端資料庫。
- **共用核心 (`packages/shared`)**：純整數金額運算、`Asia/Hong_Kong` 出糧週期演算法、多幣別匯率工具、商戶正規化與 Zod 驗證 Schema。

---

## 本地開發與測試

前置需求：**Node.js 22+** 與 **npm**。

```powershell
# 1. 安裝依賴
npm install

# 2. 建置共用模組
npm run build --workspace=@ledgerflow/shared

# 3. 啟動本機開發伺服器 (http://localhost:5173)
npm run dev
```

常用指令：

```powershell
# TypeScript 類型檢查（shared + web）
npm run typecheck

# 執行本機複式帳本引擎與核心功能單元測試
npm test

# 正式建置靜態 PWA (含離線 Service Worker)
npm run build
```

---

## 部署方式（GitHub Pages 自動部署，零 Cloudflare / 零 Neon）

每次推送至 `main` 分支時，GitHub Actions（`.github/workflows/deploy-pages.yml`）會自動建置並部署至：
- **線上網址**：`https://terrychow0515.github.io/ledgerflow/`

如需於其他根路徑網域部署，直接執行 `npm run build` 並上傳 `apps/web/dist` 即可。

### iOS 原生 App（`.ipa`）
GitHub Actions（`.github/workflows/build-ios-ipa.yml`）會於每次推送至 `main` 時自動編譯未簽署 `.ipa`，可供 SideStore / AltStore / iloader 側載安裝，享完整原生 Face ID 與離線體驗。

## 進階文件
- [Google Drive 同步設定指南](docs/google-drive-setup-guide.md)
- [iPhone 捷徑自動記帳指南](docs/ios-shortcut-guide.md)
- [iOS 原生 App 安裝指南](docs/ios-native-install-guide.md)
