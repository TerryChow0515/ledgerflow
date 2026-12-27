import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import { isNativeApp } from './lib/native';
import { installVitePreloadErrorGuard } from './lib/pwa-preload-guard';
import {
  attachPwaAutoUpdateListeners,
  checkForPwaUpdateNow,
  notifyPwaUpdateAvailable,
} from './lib/pwa-update';
import './index.css';

// v4.5: 攔截 PWA 版本更新時舊分頁懶載入 chunk 失效錯誤並安全重載
installVitePreloadErrorGuard();

// 僅於瀏覽器／PWA 模式註冊 Service Worker（原生 Capacitor App 直接讀取內嵌離線資源）
if (!isNativeApp()) {
  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      notifyPwaUpdateAvailable(() => updateSW(true));
    },
    onRegisteredSW(_swUrl, registration) {
      attachPwaAutoUpdateListeners(registration, () => updateSW(true));
    },
  });
  // v9.0: 若 SW 尚未完成註冊或於非 SW 環境，仍在啟動時主動直連 version.json 檢查更新
  void checkForPwaUpdateNow();
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
