# LedgerFlow R2 Offline Parser & Detection Benchmark Report

- **Generated At**: 2026-12-21T15:25:03.545Z
- **Dataset Seed**: 20261215
- **Baseline Git HEAD**: `3a3fe4fee5370fd058729a6a55c7d99240eb514e` (captured 2026-12-15T15:07:14.463Z)
- **Optimized Git HEAD**: `3a3fe4fee5370fd058729a6a55c7d99240eb514e`

## Summary Comparison (Baseline vs Optimized)

| Metric | Baseline | Optimized | Delta |
|---|---:|---:|---:|
| Overall: Bank/Method Recognition | 85.1% | 100.0% | +14.9 pp |
| Overall: PDF Transaction F1 | 100.0% | 100.0% | 0.0 pp |
| Overall: Gmail Parse Decision Accuracy | 100.0% | 100.0% | 0.0 pp |
| Overall: PII Redaction F1 | 96.8% | 100.0% | +3.2 pp |
| Overall: Duplicate Detection F1 | 100.0% | 100.0% | 0.0 pp |
| Overall: AI OCR Fixtures Accuracy | 33.3% | 100.0% | +66.7 pp |
| PDF: Bank Hint Accuracy | 92.3% | 100.0% | +7.7 pp |
| PDF: Date Accuracy | 100.0% | 100.0% | 0.0 pp |
| PDF: Amount Exact-Cents Accuracy | 95.1% | 100.0% | +4.9 pp |
| PDF: Merchant Match Rate | 100.0% | 100.0% | 0.0 pp |
| PDF: TxKind Accuracy | 100.0% | 100.0% | 0.0 pp |
| PDF: Category Accuracy | 83.3% | 91.7% | +8.3 pp |
| PDF: Payment Notice F1 | 100.0% | 100.0% | 0.0 pp |
| PDF: Generic FPS F1 | 100.0% | 100.0% | 0.0 pp |
| Screenshots: Method Hint Accuracy | 72.2% | 100.0% | +27.8 pp |
| Gmail: Bank Hint Accuracy | 93.8% | 100.0% | +6.3 pp |
| Gmail: Amount Accuracy | 100.0% | 100.0% | 0.0 pp |
| Gmail: Merchant Accuracy | 87.5% | 100.0% | +12.5 pp |
| Gmail: TxKind Accuracy | 100.0% | 100.0% | 0.0 pp |
| Gmail: Category Accuracy | 75.0% | 91.7% | +16.7 pp |
| PII: Span Recall | 100.0% | 100.0% | 0.0 pp |
| PII: Non-PII Preservation Precision | 97.7% | 100.0% | +2.3 pp |
| Duplicate: Precision | 100.0% | 100.0% | 0.0 pp |
| Duplicate: Recall | 100.0% | 100.0% | 0.0 pp |
| Duplicate: Keep Recommendation Accuracy | 100.0% | 100.0% | 0.0 pp |

## Error Analysis (Baseline vs Optimized Remaining Errors)

### pdfStatements (Baseline errors: 9, Optimized errors: 3)
- `{"id":"stmt_04_bochk_savings_fps","field":"category","merchant":"FPS ALIPAYHK EDDA TOPUP","expected":"其他支出","actual":"待分類"}`
- `{"id":"stmt_04_bochk_savings_fps","field":"category","merchant":"FPS PAYME WALLET TRANSFER","expected":"其他支出","actual":"待分類"}`
- `{"id":"stmt_09_za_bank","field":"category","merchant":"FPS TRANSFER TO PAYME","expected":"其他支出","actual":"待分類"}`
- Fixed 6 baseline defect(s) (sample fixed: `{"id":"stmt_05_sc_simply_cash","field":"amountCents","merchant":"MANNINGS STORE 104","expected":16800,"actual":10416800}`).

### paymentScreenshots (Baseline errors: 5, Optimized errors: 0)
- 0 remaining errors.
- Fixed 5 baseline defect(s) (sample fixed: `{"id":"ss_payme_01_tamjai","expected":"PayMe","actual":"HSBC 滙豐"}`).

### gmailAlerts (Baseline errors: 6, Optimized errors: 1)
- `{"id":"email_04_payme_dinner","field":"category","expected":"餐飲","actual":"待分類"}`
- Fixed 5 baseline defect(s) (sample fixed: `{"id":"email_04_payme_dinner","field":"bankHint","expected":"PayMe","actual":"HSBC 滙豐"}`).

### piiRedaction (Baseline errors: 1, Optimized errors: 0)
- 0 remaining errors.
- Fixed 1 baseline defect(s) (sample fixed: `{"id":"pii_09_hk_phone_label","field":"overRedaction","expected":"10/12","actual":"$1[PHONE]/12 NETFLIX 78.00"}`).

### duplicateDetection (Baseline errors: 0, Optimized errors: 0)
- 0 remaining errors.

### aiOcrFixtures (Baseline errors: 4, Optimized errors: 0)
- 0 remaining errors.
- Fixed 4 baseline defect(s) (sample fixed: `{"id":"ai_01_valid_json_receipt","expected":"parseReceiptOcrResponsePayload export","actual":"missing"}`).

