/**
 * 瀏覽器端 PaddleOCR v4（RapidOCR ONNX）高精度離線識字引擎：
 * - 專為非 iOS 原生用戶端（iPhone Safari PWA、Android Chrome/Edge、Windows/Mac 瀏覽器）設計
 * - 零伺服器、100% 本機推論、嚴守 CSP（同源 WASM + 'wasm-unsafe-eval'）
 * - 首次讀單或於設定「Wi-Fi 預載」時下載 ~15.6 MB 模型並永久存入 Cache API，之後完全離線秒開
 * - 帶 DBNet 文字框偵測（自然過濾花式 Logo 圖案）＋ XY 座標同行左右對齊
 * - 任何環境不支援／未下載且離線／發生異常時安全回傳 null，無縫退回 Tesseract WASM 保底
 */

export const ONNX_OCR_CACHE_NAME = 'ledgerflow-onnx-models-v1';

export const ONNX_OCR_MODEL_SOURCES = {
  det: {
    cacheKey: 'https://ledgerflow.local/onnx/ch_PP-OCRv4_det_infer.onnx',
    urls: [
      'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
    ],
  },
  rec: {
    cacheKey: 'https://ledgerflow.local/onnx/ch_PP-OCRv4_rec_infer.onnx',
    urls: [
      'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx',
    ],
  },
  dict: {
    cacheKey: 'https://ledgerflow.local/onnx/ppocr_keys_v1.txt',
    urls: [
      'https://cdn.jsdelivr.net/gh/PaddlePaddle/PaddleOCR@release/2.7/ppocr/utils/ppocr_keys_v1.txt',
      'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/release/2.7/ppocr/utils/ppocr_keys_v1.txt',
    ],
  },
} as const;

export interface OcrTextBox {
  text: string;
  score: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DetectedRectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * 將帶 XY 座標的 OCR 文字框按水平行群組並由上而下、由左而右組合為文字，
 * 同時過濾低可信度 Logo 雜訊（score < minScore）。
 */
export function assembleOcrBoxesToLines(boxes: OcrTextBox[], minScore = 0.45): string {
  const valid = boxes
    .filter((b) => b.score >= minScore && b.text.trim().length > 0)
    .map((b) => {
      const midY = (b.top + b.bottom) / 2;
      const height = Math.max(1, b.bottom - b.top);
      return { ...b, text: b.text.trim(), midY, height };
    })
    .sort((a, b) => a.midY - b.midY || a.left - b.left);

  if (valid.length === 0) return '';

  const heights = valid.map((b) => b.height).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)] ?? 16;
  const rowTolerance = Math.max(8, medianH * 0.55);

  const rows: Array<{ anchorY: number; items: typeof valid }> = [];
  for (const box of valid) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(box.midY - lastRow.anchorY) <= rowTolerance) {
      lastRow.items.push(box);
      const count = lastRow.items.length;
      lastRow.anchorY = (lastRow.anchorY * (count - 1) + box.midY) / count;
    } else {
      rows.push({ anchorY: box.midY, items: [box] });
    }
  }

  return rows
    .map((row) =>
      row.items
        .sort((a, b) => a.left - b.left)
        .map((item) => item.text)
        .join(' '),
    )
    .join('\n');
}

/**
 * 純 JS BFS 連通域萃取：由 DBNet 機率圖（probMap）抽出文字框並還原至原圖座標。
 */
export function extractTextBoxesFromDetMap(
  probMap: Float32Array,
  mapW: number,
  mapH: number,
  scaleX: number,
  scaleY: number,
  imgW: number,
  imgH: number,
  threshold = 0.3,
): DetectedRectBox[] {
  const total = mapW * mapH;
  if (total === 0 || probMap.length < total) return [];
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const boxes: DetectedRectBox[] = [];

  for (let y = 0; y < mapH; y += 1) {
    const rowOff = y * mapW;
    for (let x = 0; x < mapW; x += 1) {
      const startIdx = rowOff + x;
      if (visited[startIdx] || probMap[startIdx]! < threshold) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;

      while (head < tail) {
        const cur = queue[head++]!;
        const cy = Math.floor(cur / mapW);
        const cx = cur - cy * mapW;
        area += 1;

        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx > 0) {
          const n = cur - 1;
          if (!visited[n] && probMap[n]! >= threshold) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cx + 1 < mapW) {
          const n = cur + 1;
          if (!visited[n] && probMap[n]! >= threshold) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cy > 0) {
          const n = cur - mapW;
          if (!visited[n] && probMap[n]! >= threshold) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cy + 1 < mapH) {
          const n = cur + mapW;
          if (!visited[n] && probMap[n]! >= threshold) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (area < 12 || bw < 4 || bh < 4) continue;

      // 標準 DBNet unclip 外擴，確保邊緣筆畫與小數點不被切掉
      const pad = Math.max(2, Math.round(Math.min(bw, bh) * 0.35));
      const left = Math.max(0, Math.floor((minX - pad) * scaleX));
      const top = Math.max(0, Math.floor((minY - pad) * scaleY));
      const right = Math.min(imgW, Math.ceil((maxX + 1 + pad) * scaleX));
      const bottom = Math.min(imgH, Math.ceil((maxY + 1 + pad) * scaleY));
      if (right - left < 8 || bottom - top < 8) continue;

      boxes.push({ left, top, right, bottom });
    }
  }

  return boxes
    .sort((a, b) => a.top - b.top || a.left - b.left)
    .slice(0, 120);
}

/**
 * PaddleOCR 標準 CTC Greedy 解碼（index 0 為 blank，重複連續索引自動摺疊，index - 1 查字典）。
 */
export function decodeCtcRecognitionLogits(
  logits: Float32Array,
  seqLen: number,
  vocabSize: number,
  dict: string[],
): { text: string; score: number } {
  if (seqLen <= 0 || vocabSize <= 0 || logits.length < seqLen * vocabSize) {
    return { text: '', score: 0 };
  }

  let prevIdx = 0;
  let scoreSum = 0;
  let charCount = 0;
  const chars: string[] = [];

  for (let t = 0; t < seqLen; t += 1) {
    const offset = t * vocabSize;
    let maxIdx = 0;
    let maxProb = logits[offset]!;
    for (let c = 1; c < vocabSize; c += 1) {
      const val = logits[offset + c]!;
      if (val > maxProb) {
        maxProb = val;
        maxIdx = c;
      }
    }

    if (maxIdx > 0 && maxIdx !== prevIdx) {
      const ch = dict[maxIdx - 1];
      if (ch !== undefined) {
        chars.push(ch);
        scoreSum += Math.max(0, Math.min(1, maxProb));
        charCount += 1;
      }
    }
    prevIdx = maxIdx;
  }

  return {
    text: chars.join(''),
    score: charCount > 0 ? scoreSum / charCount : 0,
  };
}

function isCacheApiSupported(): boolean {
  return typeof caches !== 'undefined' && typeof caches.open === 'function';
}

export async function getOnnxPaddleOcrCacheStatus(): Promise<{
  cached: boolean;
  supported: boolean;
}> {
  if (!isCacheApiSupported()) {
    return { cached: false, supported: false };
  }
  try {
    const cache = await caches.open(ONNX_OCR_CACHE_NAME);
    const [det, rec, dict] = await Promise.all([
      cache.match(ONNX_OCR_MODEL_SOURCES.det.cacheKey),
      cache.match(ONNX_OCR_MODEL_SOURCES.rec.cacheKey),
      cache.match(ONNX_OCR_MODEL_SOURCES.dict.cacheKey),
    ]);
    return { cached: Boolean(det && rec && dict), supported: true };
  } catch {
    return { cached: false, supported: false };
  }
}

export async function clearOnnxPaddleOcrCache(): Promise<void> {
  cachedEnginePromise = null;
  if (!isCacheApiSupported()) return;
  try {
    await caches.delete(ONNX_OCR_CACHE_NAME);
  } catch {
    // ignore
  }
}

async function fetchModelWithCache(
  urls: readonly string[],
  cacheKey: string,
  onProgress?: (msg: string) => void,
  label?: string,
): Promise<ArrayBuffer> {
  if (isCacheApiSupported()) {
    try {
      const cache = await caches.open(ONNX_OCR_CACHE_NAME);
      const hit = await cache.match(cacheKey);
      if (hit) {
        return await hit.arrayBuffer();
      }
    } catch {
      // ignore cache read error
    }
  }

  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      if (label) onProgress?.(`首次下載 ${label}（完成後永久離線快取）...`);
      const res = await fetch(url, { cache: 'force-cache', mode: 'cors' });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 1024) {
        lastErr = new Error('模型檔案不完整');
        continue;
      }
      if (isCacheApiSupported()) {
        try {
          const cache = await caches.open(ONNX_OCR_CACHE_NAME);
          await cache.put(
            cacheKey,
            new Response(buf.slice(0), {
              status: 200,
              headers: { 'Content-Type': 'application/octet-stream' },
            }),
          );
        } catch {
          // quota exceeded or private mode — still usable for current session
        }
      }
      return buf;
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(`無法下載 ${label ?? 'ONNX 模型'}`);
}

interface LoadedOnnxPaddleEngine {
  ort: typeof import('onnxruntime-web/wasm');
  detSession: import('onnxruntime-web/wasm').InferenceSession;
  recSession: import('onnxruntime-web/wasm').InferenceSession;
  dict: string[];
}

let cachedEnginePromise: Promise<LoadedOnnxPaddleEngine> | null = null;

async function getOrInitOnnxEngine(
  onProgress?: (msg: string) => void,
): Promise<LoadedOnnxPaddleEngine> {
  if (cachedEnginePromise) return cachedEnginePromise;

  cachedEnginePromise = (async () => {
    const [ort, wasmUrlMod, mjsUrlMod] = await Promise.all([
      import('onnxruntime-web/wasm'),
      import('onnxruntime-web/ort-wasm-simd-threaded.wasm?url'),
      import('onnxruntime-web/ort-wasm-simd-threaded.mjs?url'),
    ]);

    const baseHref = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;
    ort.env.wasm.wasmPaths = {
      wasm: new URL(wasmUrlMod.default, baseHref).href,
      mjs: new URL(mjsUrlMod.default, baseHref).href,
    };

    const [detBuf, recBuf, dictBuf] = await Promise.all([
      fetchModelWithCache(
        ONNX_OCR_MODEL_SOURCES.det.urls,
        ONNX_OCR_MODEL_SOURCES.det.cacheKey,
        onProgress,
        '文字偵測模型（4.7 MB）',
      ),
      fetchModelWithCache(
        ONNX_OCR_MODEL_SOURCES.rec.urls,
        ONNX_OCR_MODEL_SOURCES.rec.cacheKey,
        onProgress,
        '中英文辨識模型（10.9 MB）',
      ),
      fetchModelWithCache(
        ONNX_OCR_MODEL_SOURCES.dict.urls,
        ONNX_OCR_MODEL_SOURCES.dict.cacheKey,
        onProgress,
        '繁簡中英字典',
      ),
    ]);

    onProgress?.('正在啟動本機 PaddleOCR ONNX 引擎...');
    const dictText = new TextDecoder('utf-8').decode(dictBuf);
    const dict = dictText.split(/\r?\n/).filter((l, idx, arr) => idx < arr.length - 1 || l.length > 0);
    // PaddleOCR 字典末位補上空格字元，匹配 CTC 輸出維度
    dict.push(' ');

    const [detSession, recSession] = await Promise.all([
      ort.InferenceSession.create(new Uint8Array(detBuf), {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'basic',
      }),
      ort.InferenceSession.create(new Uint8Array(recBuf), {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'basic',
      }),
    ]);

    return { ort, detSession, recSession, dict };
  })().catch((err) => {
    cachedEnginePromise = null;
    throw err;
  });

  return cachedEnginePromise;
}

/**
 * 供設定頁於 Wi-Fi 環境一鍵預載離線高精度 OCR 模型（~15.6 MB，完成後永久本機快取）。
 */
export async function preloadOnnxPaddleOcrModels(
  onProgress?: (msg: string) => void,
): Promise<void> {
  await Promise.all([
    fetchModelWithCache(
      ONNX_OCR_MODEL_SOURCES.det.urls,
      ONNX_OCR_MODEL_SOURCES.det.cacheKey,
      onProgress,
      '文字偵測模型（4.7 MB）',
    ),
    fetchModelWithCache(
      ONNX_OCR_MODEL_SOURCES.rec.urls,
      ONNX_OCR_MODEL_SOURCES.rec.cacheKey,
      onProgress,
      '中英文辨識模型（10.9 MB）',
    ),
    fetchModelWithCache(
      ONNX_OCR_MODEL_SOURCES.dict.urls,
      ONNX_OCR_MODEL_SOURCES.dict.cacheKey,
      onProgress,
      '繁簡中英字典',
    ),
  ]);
}

function roundUpTo32(n: number): number {
  return Math.max(32, Math.ceil(n / 32) * 32);
}

/**
 * 執行 PaddleOCR v4 ONNX 瀏覽器本機辨識。
 * 環境不支援、離線尚未快取或推論失敗時安全回傳 null，由呼叫端退回 Tesseract WASM。
 */
export async function recognizeImageTextWithOnnxPaddleOcr(
  blob: Blob,
  onProgress?: (msg: string) => void,
): Promise<string | null> {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    typeof createImageBitmap !== 'function'
  ) {
    return null;
  }

  // 若裝置明確離線且模型尚未下載快取，立即跳過避免卡住逾時
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (isOffline) {
    const status = await getOnnxPaddleOcrCacheStatus();
    if (!status.cached) return null;
  }

  try {
    const engine = await getOrInitOnnxEngine(onProgress);
    const { ort, detSession, recSession, dict } = engine;

    const bitmap = await createImageBitmap(blob);
    const srcW = bitmap.width;
    const srcH = bitmap.height;
    if (srcW < 8 || srcH < 8) {
      bitmap.close?.();
      return null;
    }

    // 1) 縮放至 DBNet 適配尺寸（長邊上限 960px、32 的倍數，避免手機 Safari 爆 RAM）
    const maxDetSide = 960;
    const detScale = Math.min(1, maxDetSide / Math.max(srcW, srcH));
    const detW = roundUpTo32(Math.round(srcW * detScale));
    const detH = roundUpTo32(Math.round(srcH * detScale));

    const detCanvas = document.createElement('canvas');
    detCanvas.width = detW;
    detCanvas.height = detH;
    const detCtx = detCanvas.getContext('2d');
    if (!detCtx) {
      bitmap.close?.();
      return null;
    }
    detCtx.fillStyle = '#FFFFFF';
    detCtx.fillRect(0, 0, detW, detH);
    detCtx.drawImage(bitmap, 0, 0, detW, detH);

    const detPixels = detCtx.getImageData(0, 0, detW, detH).data;
    const detPlaneSize = detW * detH;
    const detInput = new Float32Array(3 * detPlaneSize);
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    for (let i = 0; i < detPlaneSize; i += 1) {
      const p = i * 4;
      detInput[i] = (detPixels[p]! / 255 - mean[0]!) / std[0]!;
      detInput[detPlaneSize + i] = (detPixels[p + 1]! / 255 - mean[1]!) / std[1]!;
      detInput[detPlaneSize * 2 + i] = (detPixels[p + 2]! / 255 - mean[2]!) / std[2]!;
    }

    onProgress?.('正在以 PaddleOCR ONNX 偵測收據文字行...');
    const detInputName = detSession.inputNames[0]!;
    const detOutMap = await detSession.run({
      [detInputName]: new ort.Tensor('float32', detInput, [1, 3, detH, detW]),
    });
    const detOutputName = detSession.outputNames[0]!;
    const detTensor = detOutMap[detOutputName]!;
    const detData = detTensor.data as Float32Array;
    const outH = Number(detTensor.dims[detTensor.dims.length - 2]);
    const outW = Number(detTensor.dims[detTensor.dims.length - 1]);

    const boxes = extractTextBoxesFromDetMap(
      detData,
      outW,
      outH,
      srcW / Math.max(1, outW),
      srcH / Math.max(1, outH),
      srcW,
      srcH,
      0.3,
    );
    if (boxes.length === 0) {
      bitmap.close?.();
      return null;
    }

    // 2) 逐框裁切送入 PP-OCRv4 辨識模型（固定高度 48px，上限寬度 640px）
    onProgress?.(`正在辨識 ${boxes.length} 行文字（ONNX 本機高精度）...`);
    const recCanvas = document.createElement('canvas');
    const recCtx = recCanvas.getContext('2d');
    if (!recCtx) {
      bitmap.close?.();
      return null;
    }
    const recInputName = recSession.inputNames[0]!;
    const recOutputName = recSession.outputNames[0]!;
    const recognized: OcrTextBox[] = [];

    for (let i = 0; i < boxes.length; i += 1) {
      const box = boxes[i]!;
      const bw = Math.max(1, box.right - box.left);
      const bh = Math.max(1, box.bottom - box.top);
      const recH = 48;
      const recW = Math.min(640, Math.max(32, Math.ceil((bw / bh) * recH)));

      recCanvas.width = recW;
      recCanvas.height = recH;
      recCtx.fillStyle = '#FFFFFF';
      recCtx.fillRect(0, 0, recW, recH);
      recCtx.drawImage(bitmap, box.left, box.top, bw, bh, 0, 0, recW, recH);

      const pixels = recCtx.getImageData(0, 0, recW, recH).data;
      const planeSize = recW * recH;
      const recInput = new Float32Array(3 * planeSize);
      for (let pIdx = 0; pIdx < planeSize; pIdx += 1) {
        const p = pIdx * 4;
        recInput[pIdx] = (pixels[p]! / 255 - 0.5) / 0.5;
        recInput[planeSize + pIdx] = (pixels[p + 1]! / 255 - 0.5) / 0.5;
        recInput[planeSize * 2 + pIdx] = (pixels[p + 2]! / 255 - 0.5) / 0.5;
      }

      const recOutMap = await recSession.run({
        [recInputName]: new ort.Tensor('float32', recInput, [1, 3, recH, recW]),
      });
      const recTensor = recOutMap[recOutputName]!;
      const seqLen = Number(recTensor.dims[1]);
      const vocabSize = Number(recTensor.dims[2]);
      const decoded = decodeCtcRecognitionLogits(
        recTensor.data as Float32Array,
        seqLen,
        vocabSize,
        dict,
      );
      if (decoded.text.trim()) {
        recognized.push({
          text: decoded.text,
          score: decoded.score,
          left: box.left,
          top: box.top,
          right: box.right,
          bottom: box.bottom,
        });
      }
    }

    bitmap.close?.();
    const assembled = assembleOcrBoxesToLines(recognized, 0.45).trim();
    return assembled || null;
  } catch {
    return null;
  }
}
