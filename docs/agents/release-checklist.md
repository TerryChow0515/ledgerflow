# LedgerFlow Release Checklist

Consult this file only when bumping a version, building PWA/iOS bundles, or pushing a release to `main`.

## 1. Version Sync (3 Places)

Update all three together so the Settings footer, update prompt (`version.json`), and iOS bundle stay aligned:

1. `package.json` (root) — `"version": "X.Y.Z"`
2. `apps/web/src/lib/pwa-update.ts` — fallback return value inside `getDisplayAppVersion()` (`'X.Y'`)
3. `apps/web/ios/App/App.xcodeproj/project.pbxproj` — `MARKETING_VERSION = X.Y;` and increment `CURRENT_PROJECT_VERSION`

## 2. Verification & Build (PowerShell 5.1)

Run from `c:\Users\User\Desktop\ledgerflow`:

```powershell
# Only if packages/shared changed:
npm run build --workspace=@ledgerflow/shared

# Typecheck & full test suite (includes repo-wide privacy audit firewall)
npm run typecheck; Write-Host "TYPECHECK_EXIT=$LASTEXITCODE"
npm test; Write-Host "TEST_EXIT=$LASTEXITCODE"

# Apple HIG color guard (must be 0)
$hits = Get-ChildItem -Path apps\web\src -Recurse -Include '*.ts','*.tsx','*.css' | Select-String -Pattern '\b(?:emerald|slate)-\d'
Write-Host "BAD_COLORS=$($hits.Count)"

# Web production build + verify version.json is NOT in SW precache manifest
npm run build --workspace=@ledgerflow/web
Get-Content apps\web\dist\version.json -Raw
Select-String -Path apps\web\dist\sw.js -Pattern 'version\.json'
```

Confirm in `dist/sw.js` that `version.json` appears only in the runtime fetch bypass, never inside the precache manifest array.

## 3. Native iOS Sync

```powershell
Set-Location 'c:\Users\User\Desktop\ledgerflow\apps\web'
npm run build:native
if ($LASTEXITCODE -eq 0) { npx cap copy ios }
Write-Host "NATIVE_EXIT=$LASTEXITCODE"
```

## 4. Graph Refresh, Commit & Push

```powershell
Set-Location 'c:\Users\User\Desktop\ledgerflow'
graphify update . --no-cluster
git status --short
git add -A
git commit -m "feat(vX.Y): concise summary"
git push origin main
```

GitHub Actions automatically deploys GitHub Pages (`deploy-pages.yml`) and compiles the unsigned `.ipa` (`build-ios-ipa.yml`).
