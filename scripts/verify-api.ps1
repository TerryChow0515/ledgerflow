param(
  [string]$BaseUrl = "http://localhost:8787",
  [string]$WebhookSecret = "dev-webhook-secret"
)

$ErrorActionPreference = "Stop"

Write-Host "==> 1. 檢查 API 健康狀態 ($BaseUrl/api/health)" -ForegroundColor Cyan
$health = Invoke-RestMethod -Uri "$BaseUrl/api/health" -Method GET
Write-Host "    Health OK: $($health.ok)" -ForegroundColor Green

Write-Host "==> 2. 測試 Webhook 自動分類與去重（連續兩次送出 譚仔 HK$64）" -ForegroundColor Cyan
$headers = @{
  "Authorization" = "Bearer $WebhookSecret"
  "Content-Type"  = "application/json; charset=utf-8"
}
$nowIso = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
$body = @{
  merchantName = "譚仔"
  amountCents  = 6400
  occurredAt   = $nowIso
} | ConvertTo-Json -Compress

$first = Invoke-RestMethod -Uri "$BaseUrl/api/transactions/webhook" -Method POST -Headers $headers -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
$second = Invoke-RestMethod -Uri "$BaseUrl/api/transactions/webhook" -Method POST -Headers $headers -Body ([System.Text.Encoding]::UTF8.GetBytes($body))

Write-Host "    第一次: deduplicated=$($first.deduplicated), status=$($first.entry.status)" -ForegroundColor Green
Write-Host "    第二次: deduplicated=$($second.deduplicated)" -ForegroundColor Green

Write-Host "==> 3. 查詢 Dashboard Summary" -ForegroundColor Cyan
$summary = Invoke-RestMethod -Uri "$BaseUrl/api/dashboard/summary" -Method GET
Write-Host "    每日安全額度 (cents): $($summary.safeToSpend.dailyAllowanceCents)" -ForegroundColor Green
Write-Host "    燃燒指數 (Pacing): $($summary.pacing.pacingIndex) ($($summary.pacing.status))" -ForegroundColor Green
Write-Host "    待確認交易筆數: $($summary.pendingReviewCount)" -ForegroundColor Green
