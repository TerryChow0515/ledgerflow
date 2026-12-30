import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as {
  version: string;
};

// 僅於正式建置注入 CSP（開發模式 HMR 需要 inline script，故不套用）；connect-src 需容許用戶自訂 https AI 端點
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "worker-src 'self' blob:",
  'frame-src https://accounts.google.com',
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const injectCsp = () => ({
  name: 'ledgerflow-inject-csp',
  apply: 'build' as const,
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
      injectTo: 'head-prepend' as const,
    },
  ],
});

const emitVersionJsonPlugin = () => ({
  name: 'ledgerflow-emit-version-json',
  apply: 'build' as const,
  closeBundle() {
    writeFileSync(
      resolve(__dirname, 'dist/version.json'),
      JSON.stringify({ version: pkg.version, builtAt: new Date().toISOString() }, null, 2),
      'utf8',
    );
  },
});

export default defineConfig(({ mode }) => {
  const isNativeBuild = mode === 'native';
  const rawBase = process.env.VITE_BASE_PATH?.trim() || '/';
  const normalizedWebBase = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const resolvedBase = isNativeBuild ? './' : normalizedWebBase;

  return {
    // 原生 Capacitor App 使用相對路徑；GitHub Pages 透過 VITE_BASE_PATH=/ledgerflow/ 自動適配子路徑
    base: resolvedBase,
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    plugins: [
      react(),
      tailwindcss(),
      injectCsp(),
      emitVersionJsonPlugin(),
      VitePWA({
        disable: isNativeBuild,
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        registerType: 'prompt',
        manifest: {
          name: '智帳通 LedgerFlow',
          short_name: '智帳通',
          description: '香港個人複式記帳與 Safe-to-Spend 現金流管家',
          theme_color: '#F2F2F7',
          background_color: '#F2F2F7',
          display: 'standalone',
          orientation: 'portrait',
          scope: normalizedWebBase,
          start_url: normalizedWebBase,
          lang: 'zh-HK',
          icons: [
            {
              src: 'icon-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'icon-maskable-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
            {
              src: 'icon.svg',
              sizes: 'any',
              type: 'image/svg+xml',
              purpose: 'any',
            },
          ],
          shortcuts: [
            {
              name: '一秒記帳',
              short_name: '記帳',
              description: '立即打開計算機快速記帳',
              url: `${normalizedWebBase}?action=quick-entry`,
              icons: [
                {
                  src: 'icon-192.png',
                  sizes: '192x192',
                  type: 'image/png',
                },
              ],
            },
            {
              name: 'AI 財務助手',
              short_name: 'AI 助手',
              description: '開啟粵語 AI 財務助手',
              url: `${normalizedWebBase}?action=ai-assistant`,
              icons: [
                {
                  src: 'icon-192.png',
                  sizes: '192x192',
                  type: 'image/png',
                },
              ],
            },
          ],
          share_target: {
            action: `${normalizedWebBase}?share-target=1`,
            method: 'POST',
            enctype: 'multipart/form-data',
            params: {
              title: 'title',
              text: 'text',
              url: 'url',
              files: [
                {
                  name: 'files',
                  accept: ['application/pdf', '.pdf', 'image/*', '.csv', 'text/csv'],
                },
              ],
            },
          },
        },
        includeManifestIcons: false,
        injectManifest: {
          // v8.4 瘦身：首屏只預快取核心殼層與主要圖示，重型 PDF/OCR Worker 改為首次使用時 runtime cache
          globPatterns: ['**/*.{js,mjs,css,html,svg,png,ico,woff2}'],
          globIgnores: [
            'version.json',
            '**/tesseract*',
            '**/pdf.worker*',
            '**/vendor-pdf*',
            '**/vendor-ocr*',
            '**/vendor-onnx*',
            '**/ort-wasm*',
            '**/worker.min*',
            'icon-512.png',
            'icon-maskable-512.png',
          ],
          maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        },
      }),
    ],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/lucide-react')) {
              return 'vendor-icons';
            }
            if (id.includes('node_modules/pdfjs-dist')) {
              return 'vendor-pdf';
            }
            if (id.includes('node_modules/tesseract')) {
              return 'vendor-ocr';
            }
            if (id.includes('node_modules/onnxruntime-web')) {
              return 'vendor-onnx';
            }
            if (id.includes('packages/shared') || id.includes('@ledgerflow/shared')) {
              return 'shared';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      port: 5173,
    },
  };
});
