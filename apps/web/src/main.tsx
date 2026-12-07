import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import { isNativeApp } from './lib/native';
import './index.css';

// 僅於瀏覽器／PWA 模式註冊 Service Worker（原生 Capacitor App 直接讀取內嵌離線資源）
if (!isNativeApp()) {
  registerSW({ immediate: true });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
