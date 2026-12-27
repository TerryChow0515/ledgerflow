# LedgerFlow Architecture & Deep-Module Guide

Consult this file when modifying a God Node, splitting a large file, or designing a new module seam.

## Graphify Low-Token Commands

Run from repo root (`c:\Users\User\Desktop\ledgerflow`). All commands run locally at 0 LLM token cost.

```powershell
# Inspect callers, callees, and exact line numbers for any symbol
graphify explain "loadVault" --graph graphify-out/graph.json

# Trace dependency path between two symbols
graphify path "QuickEntryModal" "saveVault" --graph graphify-out/graph.json

# Fast incremental rebuild after code changes
graphify update . --no-cluster

# Recompute communities & regenerate GRAPH_REPORT.md / graph.html
graphify cluster-only . --no-label
```

## Core God Nodes (Highest Blast Radius)

From `graphify-out/GRAPH_REPORT.md` (0 import cycles detected):

| Rank | Symbol | Connections | File |
| --- | --- | --- | --- |
| 1 | `loadVault()` | 211+ | `apps/web/src/lib/local-engine/vault-store.ts` |
| 2 | `displayHkd()` | 141+ | `apps/web/src/lib/privacy.ts` |
| 3 | `triggerHaptic()` | 117+ | `apps/web/src/lib/native.ts` |
| 4 | `saveVault()` | 109+ | `apps/web/src/lib/local-engine/vault-store.ts` |
| 5 | `parseHkdStringToCents()` | 95+ | `packages/shared/src/money.ts` |
| 6 | `getHkDateParts()` | 88+ | `packages/shared/src/cycle.ts` |
| 7 | `AccountDto` | 87+ | `packages/shared/src/types.ts` |
| 8 | `JournalEntryDto` | 72+ | `packages/shared/src/types.ts` |

## Largest Files (Read by Line Range, Never Whole-File)

1. `apps/web/src/components/QuickEntryModal.tsx` (~2.7k lines)
2. `apps/web/src/lib/local-engine/vault-core.ts` (~2.5k lines)
3. `apps/web/src/lib/pdf-statement.ts` (~1.9k lines)
4. `apps/web/src/components/PdfImportModal.tsx` (~1.9k lines)
5. `apps/web/src/App.tsx` (~1.8k lines)
6. `apps/web/src/lib/google-drive.ts` (~1.6k lines)
7. `apps/web/src/pages/DashboardPage.tsx` (~1.5k lines)
8. `apps/web/src/lib/local-engine/vault-store.ts` (~1.3k lines)
9. `apps/web/src/lib/byok-ai.ts` (~1.2k lines)
10. `apps/web/src/pages/LedgerPage.tsx` (~1.1k lines)

## Deep-Module Refactoring Seams (`codebase-design`)

When touching the largest files, prefer carving out **deep modules** (small interface, complex pure logic behind it, testable directly without UI):

- **Data / Encryption Seam**: `hydrateLocalCryptConfig()` must run before vault access. `vault-store.ts` is the sole codec gate for IndexedDB `vault` and `receipts` stores; when locked, `loadVault()` throws `LOCAL_DATA_LOCKED` to prevent overwriting ciphertext with a starter vault.
- **Privacy Display Seam**: `apps/web/src/lib/privacy.ts` (`displayHkd`, `displayPercent`, `maskAmountsInText`, `maskAmountsInJsonValue`) + `PrivacyAmountInput.tsx`. Keep formatting decisions behind this seam rather than per-component conditionals.
- **Statement & Screenshot Parsing Seam**: pure text-in → structured-draft-out modules (`pdf-statement.ts`, `account-screenshot-init.ts`, `local-ocr.ts`, `offline-email-import.ts`). Add regression cases in `apps/web/tests/` at this seam before touching modal UI.
- **Avoid shallow pass-through wrappers**: apply the deletion test before introducing a helper file. Only extract when complexity concentrates behind a smaller interface.

## Optional UI Audit (`hallmark`)

For brand-new pages or an explicit `/hallmark audit` / `/hallmark redesign <path>`, invoke `hallmark` (read-only audit first before changing existing Apple HIG screens). Note: `apps/web/src/components/ModalSheet.tsx` and Apple HIG system colors remain authoritative inside the app.
