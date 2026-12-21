# LedgerFlow（智帳通）評測與持續學習資料集說明

本目錄包含用於評測與強化 LedgerFlow（`pdf-statement.ts`、`gmail-alerts.ts`、`pii-redact.ts`、`duplicate-entries.ts`、`byok-ai.ts` 與本機持續學習引擎）的公開格式收據資料集鏡像與香港本地合成標註資料集。

## 1. 公開資料集來源與授權（Public Dataset Attribution）

| 資料集名稱 | 官方來源 | 授權條款 | 用途與結構 |
|---|---|---|---|
| **ICDAR 2019 SROIE** | `https://github.com/zzzDavid/ICDAR-2019-SROIE` | MIT / 研究開源 | 掃描收據圖像、OCR 行文字與 `{ company, date, address, total }` 實體標註 |
| **CORD-v2 (Consolidated Receipt Dataset)** | `https://huggingface.co/datasets/naver-clova-ix/cord-v2`<br>API: `https://datasets-server.huggingface.co/rows?dataset=naver-clova-ix/cord-v2&config=default&split=test&offset=0&length=20` | CC-BY-4.0 | 餐廳／零售收據多行明細（`gt_parse.menu`）、小計、稅項與總額（`gt_parse.total.total_price`）標註 |

## 2. 離線與線上取得指令（Offline & Online Reproducibility）

所有評測與測試**不依賴**私有外部資料或付費 API Key，可於零網路下 100% 重跑驗證：

```powershell
# 1. （可選）嘗試線上抓取 ICDAR-2019-SROIE 與 CORD-v2 樣本至 datasets/public-cache/
#    若無網路或遠端逾時，會自動回退至 datasets/public-mirrors/
npm run dataset:fetch-public

# 強制離線模式（直接使用 datasets/public-mirrors/）
node scripts/dataset/fetch-public-datasets.mjs --offline

# 2. 確定性生成香港本地合成資料集與整合公開資料集（Mulberry32 seed = 20261215）
npm run dataset:generate

# 3. 執行資料集完整性與 PDF/PNG 解碼驗證測試
npx vitest run tests/r1-dataset-integrity.test.ts --dir apps/web
```

## 3. 目錄結構

```text
datasets/
├── README.md                          # 本說明文件
├── manifest.json                      # 全資料集索引與檔案 SHA-256 校驗碼
├── public-mirrors/                    # 倉庫內建公開格式鏡像（確保離線 100% 可重跑）
│   ├── sroie/                         # SROIE 格式：images/*.png, entities/*.json, ocr_lines/*.txt
│   └── cord-v2/                       # CORD-v2 格式：images/*.png, annotations/*.json
├── public-cache/                      # （可選）線上執行 dataset:fetch-public 時快取之下載檔
└── generated/                         # dataset:generate 確定性產出之標註資料集
    ├── payment_screenshots/           # (a) 香港付款方式截圖 PNG + OCR + Ground-Truth JSON (>= 18)
    ├── pdf_statements/                # (b) 真實 PDF-1.4 香港銀行／信用卡月結單 + Ground-Truth JSON (>= 12)
    ├── receipt_photos/                # (c) 公開資料集映射樣本 + 香港本地收據 PNG + OCR + Ground-Truth JSON (>= 18)
    ├── emails/                        # 配套銀行／錢包電郵通知評測集 (>= 16)
    ├── pii_samples/                   # 配套含 Span 標註之 HK PII 去敏評測集 (>= 15)
    ├── duplicate_pairs/               # 配套重複／非重複交易對評測集 (>= 16)
    └── ai_ocr_fixtures/               # 配套確定性 AI OCR / 重解析輸入與預期輸出夾具
```

## 4. 統一 Ground-Truth JSON Schema

所有三大類主要樣本（`payment_screenshot`、`pdf_statement`、`receipt_photo`）均遵循統一結構：

- `id`: 唯一樣本識別碼
- `datasetClass`: `'payment_screenshot' | 'pdf_statement' | 'receipt_photo'`
- `sourceType`: `'public_fetched' | 'public_schema_mirror' | 'synthetic_hk'`
- `sourceRef`: `'ICDAR-2019-SROIE' | 'CORD-v2' | 'hk-synthetic-v1'`
- `filePath`: 相對於 `datasets/` 的媒體檔路徑
- `mimeType`: `'image/png' | 'image/jpeg' | 'application/pdf'`
- `expectedBankOrMethod`: 預期銀行標籤（對齊 `BANK_HINTS`）或電子錢包名稱
- `expectedCurrency`: `'HKD' | 'MYR' | 'IDR' | 'JPY' | 'USD' | 'CNY' | 'TWD' | 'GBP'`
- `expectedTransactions`: 預期解析交易清單（含 `dateKey`, `merchantName`, `merchantAliases`, `amountCents`, `txKind`, `expectedCategoryName`, `isPaymentNotice`, `isGenericFpsTransfer`, `lineItems`）
- `expectedPiiTokens`: 預期遮蔽的 PII Token 與必須完整保留的白名單（日期／金額／商戶）
- `ocrText`: 圖片樣本的文字層，供離線 OCR／AI 夾具評測管線使用
