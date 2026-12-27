/**
 * 統一將常見英文瀏覽器／網絡／儲存／JSON 錯誤轉為香港繁體中文友善訊息（Muse P2 #24）。
 */
export function formatFriendlyErrorMessage(
  err: unknown,
  fallback = '操作失敗，請稍後再試',
): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : '';
  const msg = raw.trim();
  if (!msg) return fallback;

  if (/failed to fetch|networkerror|load failed|err_internet_disconnected|network error/i.test(msg)) {
    return '網絡連線失敗，請檢查網絡或切換離線模式後重試';
  }
  if (/aborterror|the user aborted a request|signal is aborted|timed out|timeout/i.test(msg)) {
    return '操作已取消或連線逾時，請稍後重試';
  }
  if (/quotaexceedederror|exceeded the quota|storage quota/i.test(msg)) {
    return '本機儲存空間不足，建議清理舊收據圖片或先匯出 JSON 備份';
  }
  if (/unexpected token|unexpected end of json|json\.parse|is not valid json/i.test(msg)) {
    return '檔案或回應格式損毀（無效 JSON），請確認檔案內容後重試';
  }
  if (/notallowederror|permission denied/i.test(msg)) {
    return '權限未獲允許，請於瀏覽器或系統設定開啟權限後重試';
  }

  // 若訊息已包含中文，直接保留原意
  if (/[\u4e00-\u9fff]/.test(msg)) {
    return msg;
  }

  // 隱藏純英文 JS 執行時期例外字串，避免影響閱讀體驗
  if (/^(?:typeerror|referenceerror|syntaxerror|rangeerror)\b|cannot read propert/i.test(msg)) {
    return fallback;
  }

  return msg;
}
