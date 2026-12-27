# LedgerFlow Agent Rules

Local-First zero-server Hong Kong double-entry accounting PWA & Capacitor iOS app (`packages/shared`, `apps/web`). Respond in concise Hong Kong Traditional Chinese.

## Token Discipline (Graphify First)

- **Query the graph before reading large files (>500 lines)**: run `graphify explain "<symbol>" --graph graphify-out/graph.json` or `graphify path "<A>" "<B>" --graph graphify-out/graph.json` (0 LLM tokens), then read only the reported `StartLine`/`EndLine` window.
- **Tight inner loop**: run a single relevant test file while iterating (`npx vitest run tests/<file>` inside `apps/web`); run full `npm run typecheck` and `npm test` once before committing.
- **Keep the graph fresh**: after structural changes, run `graphify update . --no-cluster` (0 LLM tokens).
- **Avoid redundant lookups**: treat `package.json`, `vite.config.ts`, and `tsconfig.json` as live sources of truth.

## Non-Negotiable Invariants

- **Shell**: Windows PowerShell 5.1 — chain with `;` and inspect `$LASTEXITCODE` (use PowerShell cmdlets, `Get-ChildItem -Recurse` for recursive searches).
- **Money & Double-Entry**: store ledger amounts as integer HKD cents and rates as integer bps. Keep non-liquid assets (`time_deposit`, `investment`, `mpf`) out of Safe-to-Spend.
- **Privacy Masking**: keep `.tsx` files at 0 raw `formatHkd(` calls and 0 `HK$${` templates — route display through `displayHkd`, `displayPercent`, `maskAmountsInText`, and `<PrivacyAmountInput>` (`apps/web/src/lib/privacy.ts`). Keep the AI outbound preview JSON unmasked with its explicit disclosure banner.
- **UI & Routing**: use Apple HIG system colors only (0 `emerald-*` or `slate-*` in `apps/web/src`). Wrap modals in `ModalSheet`. Prefix static asset URLs with `import.meta.env.BASE_URL` for GitHub Pages `/ledgerflow/` compatibility.
- **Shared Build Order**: after editing `packages/shared/src/*`, run `npm run build --workspace=@ledgerflow/shared` before `npm run typecheck`.
- **Security & Zero Server**: commit no secrets, `.env`, or tokens. Keep the app strictly zero-server. Route all IndexedDB `vault`/`receipts` reads and writes through `vault-store.ts` codecs so PIN encryption and `LOCAL_DATA_LOCKED` remain intact.

## Context Pointers (Load On Demand Only)

- **God-node edit, large-file split, or module design** → read `docs/agents/architecture.md` and activate `codebase-design`.
- **Non-trivial feature, tricky bug, or PR review** → use `mattpocock/skills`: `/grill-me` → `to-spec` → `tdd` for features, `diagnosing-bugs` for regressions, `code-review` for branch reviews.
- **New landing/marketing page or explicit `/hallmark audit` / `redesign`** → activate `hallmark`. Leave Hallmark unloaded during routine edits to existing Apple HIG screens.
- **Version bump, PWA/iOS build, or release push** → read `docs/agents/release-checklist.md`.
- **Google Cloud OAuth (`ledgerflow-517615`) or project history** → read `AI_HANDOVER.md`.
