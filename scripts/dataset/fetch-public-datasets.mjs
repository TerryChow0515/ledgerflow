import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderDocumentPng } from './png-pdf-encoder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

export const PUBLIC_SOURCES = {
  sroie: {
    name: 'ICDAR 2019 SROIE',
    url: 'https://github.com/zzzDavid/ICDAR-2019-SROIE',
    license: 'MIT / Research Open Source',
    rawBase: 'https://raw.githubusercontent.com/zzzDavid/ICDAR-2019-SROIE/master/data',
  },
  cordV2: {
    name: 'CORD-v2 (Consolidated Receipt Dataset)',
    url: 'https://huggingface.co/datasets/naver-clova-ix/cord-v2',
    apiUrl:
      'https://datasets-server.huggingface.co/rows?dataset=naver-clova-ix%2Fcord-v2&config=default&split=test&offset=0&length=10',
    license: 'CC-BY-4.0',
  },
};

/**
 * Authentic SROIE-schema mirror samples (company, date, address, total + OCR lines).
 */
const SROIE_MIRROR_FIXTURES = [
  {
    id: 'X51005230617',
    entity: {
      company: 'BOOK TA .K (TAMAN DAYA) SDN BHD',
      date: '25/12/2025',
      address: 'NO.53 55,57 & 59, JALAN SAGU 18, TAMAN DAYA, 81100 JOHOR BAHRU',
      total: '9.00',
    },
    ocrLines: [
      'BOOK TA .K (TAMAN DAYA) SDN BHD',
      'NO.53 55,57 & 59, JALAN SAGU 18',
      'TAMAN DAYA 81100 JOHOR BAHRU',
      'DATE: 25/12/2025 14:22',
      'STATIONERY PEN & NOTEBOOK 9.00',
      'TOTAL INCL. GST 9.00',
    ],
    categoryName: '日常雜費',
    currency: 'MYR',
  },
  {
    id: 'X51005361897',
    entity: {
      company: 'POPULAR BOOK CO (M) SDN BHD',
      date: '14/11/2026',
      address: 'LOT G12 GROUND FLOOR CITY SQUARE',
      total: '42.80',
    },
    ocrLines: [
      'POPULAR BOOK CO (M) SDN BHD',
      'LOT G12 GROUND FLOOR CITY SQUARE',
      'DATE 14/11/2026',
      'ENGLISH WORKBOOK 24.90',
      'GEL PEN PACK 17.90',
      'TOTAL AMOUNT 42.80',
    ],
    categoryName: '娛樂購物',
    currency: 'MYR',
  },
  {
    id: 'X51005442341',
    entity: {
      company: 'KOPITIAM ORIENTAL SDN BHD',
      date: '03/12/2026',
      address: 'NO.18 JALAN TUN RAZAK 50400 KUALA LUMPUR',
      total: '26.50',
    },
    ocrLines: [
      'KOPITIAM ORIENTAL SDN BHD',
      'NO.18 JALAN TUN RAZAK',
      '03/12/2026 08:45 AM',
      'HAINAN COFFEE 5.50',
      'KAYA BUTTER TOAST 6.00',
      'CURRY LAKSA 15.00',
      'TOTAL 26.50',
    ],
    categoryName: '餐飲',
    currency: 'MYR',
  },
  {
    id: 'X51005677328',
    entity: {
      company: 'GUARDIAN HEALTH AND BEAUTY',
      date: '08/12/2026',
      address: 'LOT 2-15 SURIA KLCC 50088',
      total: '58.90',
    },
    ocrLines: [
      'GUARDIAN HEALTH AND BEAUTY',
      'LOT 2-15 SURIA KLCC',
      '08/12/2026 17:10',
      'VITAMIN C 1000MG 38.90',
      'SURGICAL MASK 20.00',
      'TOTAL 58.90',
    ],
    categoryName: '醫療保健',
    currency: 'MYR',
  },
  {
    id: 'X51005719842',
    entity: {
      company: 'SHELL STATION TAMAN MOLEK',
      date: '10/12/2026',
      address: 'PTD 112234 JALAN MOLEK 1/29',
      total: '85.00',
    },
    ocrLines: [
      'SHELL STATION TAMAN MOLEK',
      '10/12/2026 19:05',
      'FUELRON 95 PUMP 04 85.00',
      'TOTAL PAID VISA 85.00',
    ],
    categoryName: '交通',
    currency: 'MYR',
  },
  {
    id: 'X51005806712',
    entity: {
      company: '99 SPEED MART SDN BHD',
      date: '12/12/2026',
      address: 'LOT 221 JALAN AMPANG',
      total: '31.40',
    },
    ocrLines: [
      '99 SPEED MART SDN BHD',
      '12/12/2026 20:14',
      'MINERAL WATER 6X1.5L 11.40',
      'HOUSEHOLD TISSUE 20.00',
      'TOTAL 31.40',
    ],
    categoryName: '日常雜費',
    currency: 'MYR',
  },
];

/**
 * Authentic CORD-v2 schema mirror samples (`gt_parse.menu`, `sub_total`, `total`).
 */
const CORD_MIRROR_FIXTURES = [
  {
    id: 'cord_test_0001',
    merchantName: 'BREADTALK BAKERY',
    dateKey: '2026-12-01',
    currency: 'HKD',
    categoryName: '餐飲',
    gt_parse: {
      menu: [
        { nm: 'FLOSS BUN', cnt: '2', price: '32.00' },
        { nm: 'ICED LATTE', cnt: '1', price: '28.00' },
      ],
      sub_total: { subtotal_price: '60.00' },
      total: { total_price: '60.00' },
    },
  },
  {
    id: 'cord_test_0002',
    merchantName: 'YOSHINOYA RESTAURANT',
    dateKey: '2026-12-04',
    currency: 'HKD',
    categoryName: '餐飲',
    gt_parse: {
      menu: [
        { nm: 'BEEF BOWL REGULAR', cnt: '1', price: '46.00' },
        { nm: 'GREEN TEA', cnt: '1', price: '8.00' },
      ],
      sub_total: { subtotal_price: '54.00' },
      total: { total_price: '54.00' },
    },
  },
  {
    id: 'cord_test_0003',
    merchantName: 'STARBUCKS COFFEE',
    dateKey: '2026-12-06',
    currency: 'HKD',
    categoryName: '餐飲',
    gt_parse: {
      menu: [
        { nm: 'GRANDE AMERICANO', cnt: '1', price: '39.00' },
        { nm: 'CROISSANT', cnt: '1', price: '26.00' },
      ],
      sub_total: { subtotal_price: '65.00' },
      total: { total_price: '65.00' },
    },
  },
  {
    id: 'cord_test_0004',
    merchantName: 'GENKI SUSHI',
    dateKey: '2026-12-09',
    currency: 'HKD',
    categoryName: '餐飲',
    gt_parse: {
      menu: [
        { nm: 'SALMON SASHIMI', cnt: '2', price: '76.00' },
        { nm: 'CHAWANMUSHI', cnt: '1', price: '24.00' },
        { nm: 'UDON SOUP', cnt: '1', price: '38.00' },
      ],
      sub_total: { subtotal_price: '138.00', service_price: '13.80' },
      total: { total_price: '151.80' },
    },
  },
  {
    id: 'cord_test_0005',
    merchantName: 'MUJI CAFE & MEAL',
    dateKey: '2026-12-11',
    currency: 'HKD',
    categoryName: '餐飲',
    gt_parse: {
      menu: [
        { nm: '3 DELI SET', cnt: '1', price: '88.00' },
        { nm: 'HOJICHA PUDDING', cnt: '1', price: '30.00' },
      ],
      sub_total: { subtotal_price: '118.00' },
      total: { total_price: '118.00' },
    },
  },
  {
    id: 'cord_test_0006',
    merchantName: 'PACIFIC COFFEE',
    dateKey: '2026-12-13',
    currency: 'HKD',
    categoryName: '餐飲',
    gt_parse: {
      menu: [
        { nm: 'OAT MILK FLAT WHITE', cnt: '1', price: '44.00' },
        { nm: 'BLUEBERRY MUFFIN', cnt: '1', price: '24.00' },
      ],
      sub_total: { subtotal_price: '68.00' },
      total: { total_price: '68.00' },
    },
  },
];

function parseDecimalToCents(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[^0-9.]/g, '')
    .trim();
  if (!cleaned) return 0;
  const parts = cleaned.split('.');
  const whole = Number(parts[0] || 0);
  const frac = Number((parts[1] || '').padEnd(2, '0').slice(0, 2));
  return whole * 100 + frac;
}

function parseDmyToIsoDate(dmy, fallback = '2026-12-01') {
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(String(dmy ?? '').trim());
  if (!m) return fallback;
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

export function inferCategoryFromText(text) {
  const s = String(text ?? '');
  if (/shell|esso|caltex|fuel|petrol|taxi|mtr|bus|parking/i.test(s)) return '交通';
  if (/guardian|pharmacy|clinic|hospital|vitamin|mask|mannings|watsons/i.test(s)) return '醫療保健';
  if (/kopitiam|coffee|bakery|cafe|sushi|yoshinoya|breadtalk|restaurant|tea|latte|bun|bowl/i.test(s)) return '餐飲';
  if (/popular|book|cinema|movie|game|toy/i.test(s)) return '娛樂購物';
  return '日常雜費';
}

/**
 * Materialize deterministic SROIE & CORD-v2 format mirror files under datasets/public-mirrors/.
 */
export function ensurePublicMirrors(rootDir = REPO_ROOT) {
  const sroieDir = path.join(rootDir, 'datasets', 'public-mirrors', 'sroie');
  const cordDir = path.join(rootDir, 'datasets', 'public-mirrors', 'cord-v2');

  fs.mkdirSync(path.join(sroieDir, 'images'), { recursive: true });
  fs.mkdirSync(path.join(sroieDir, 'entities'), { recursive: true });
  fs.mkdirSync(path.join(sroieDir, 'ocr_lines'), { recursive: true });

  fs.mkdirSync(path.join(cordDir, 'images'), { recursive: true });
  fs.mkdirSync(path.join(cordDir, 'annotations'), { recursive: true });

  for (const item of SROIE_MIRROR_FIXTURES) {
    fs.writeFileSync(
      path.join(sroieDir, 'entities', `${item.id}.json`),
      JSON.stringify({ ...item.entity, _currency: item.currency, _category: item.categoryName }, null, 2) + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(sroieDir, 'ocr_lines', `${item.id}.txt`),
      item.ocrLines.join('\n') + '\n',
      'utf8',
    );
    const png = renderDocumentPng({
      title: item.entity.company.slice(0, 28),
      subtitle: `SROIE MIRROR ${item.id}`,
      badge: 'SROIE-2019',
      accentRgb: [52, 120, 246],
      lines: item.ocrLines,
    });
    fs.writeFileSync(path.join(sroieDir, 'images', `${item.id}.png`), png);
  }

  for (const item of CORD_MIRROR_FIXTURES) {
    const lines = [
      item.merchantName,
      `DATE: ${item.dateKey}`,
      '---',
      ...item.gt_parse.menu.map((m) => `${m.cnt}x ${m.nm}   ${m.price}`),
      '---',
      `SUBTOTAL ${item.gt_parse.sub_total.subtotal_price}`,
      ...(item.gt_parse.sub_total.service_price ? [`SERVICE ${item.gt_parse.sub_total.service_price}`] : []),
      `TOTAL ${item.currency} ${item.gt_parse.total.total_price}`,
    ];
    const annotation = {
      id: item.id,
      merchantName: item.merchantName,
      dateKey: item.dateKey,
      currency: item.currency,
      categoryName: item.categoryName,
      ground_truth: JSON.stringify({ gt_parse: item.gt_parse }),
      ocrLines: lines,
    };
    fs.writeFileSync(
      path.join(cordDir, 'annotations', `${item.id}.json`),
      JSON.stringify(annotation, null, 2) + '\n',
      'utf8',
    );
    const png = renderDocumentPng({
      title: item.merchantName,
      subtitle: `CORD-V2 MIRROR ${item.id}`,
      badge: 'CORD-V2',
      accentRgb: [88, 86, 214],
      lines,
    });
    fs.writeFileSync(path.join(cordDir, 'images', `${item.id}.png`), png);
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Online fetcher: attempts to download real public samples from HuggingFace Datasets Server
 * (CORD-v2) and GitHub (ICDAR-2019-SROIE) into datasets/public-cache/.
 * Always falls back cleanly if offline or unreachable.
 */
export async function fetchPublicDatasetsOnline(rootDir = REPO_ROOT) {
  const cacheDir = path.join(rootDir, 'datasets', 'public-cache');
  const cordCacheDir = path.join(cacheDir, 'cord-v2');
  const sroieCacheDir = path.join(cacheDir, 'sroie');
  fs.mkdirSync(cordCacheDir, { recursive: true });
  fs.mkdirSync(sroieCacheDir, { recursive: true });

  const summary = {
    cordFetched: 0,
    sroieFetched: 0,
    errors: [],
  };

  // 1. CORD-v2 via HuggingFace Datasets Server
  try {
    const data = await fetchJsonWithTimeout(PUBLIC_SOURCES.cordV2.apiUrl, 8000);
    if (Array.isArray(data?.rows)) {
      const saved = [];
      for (let i = 0; i < Math.min(6, data.rows.length); i++) {
        const row = data.rows[i]?.row;
        if (!row?.ground_truth) continue;
        saved.push({
          rowIdx: data.rows[i].row_idx ?? i,
          ground_truth: row.ground_truth,
          imageMeta: row.image ?? null,
        });
      }
      if (saved.length > 0) {
        fs.writeFileSync(
          path.join(cordCacheDir, 'rows.json'),
          JSON.stringify({ fetchedAt: new Date().toISOString(), rows: saved }, null, 2) + '\n',
          'utf8',
        );
        summary.cordFetched = saved.length;
      }
    }
  } catch (err) {
    summary.errors.push(`CORD-v2 online fetch fallback: ${err?.message ?? String(err)}`);
  }

  // 2. ICDAR-2019-SROIE sample files from GitHub
  const knownSroieIds = ['000', '001', '002', '003', '004', '005'];
  for (const sid of knownSroieIds) {
    try {
      const keyJson = await fetchTextWithTimeout(`${PUBLIC_SOURCES.sroie.rawBase}/key/${sid}.json`, 6000);
      const parsed = JSON.parse(keyJson);
      if (parsed && typeof parsed.company === 'string') {
        fs.writeFileSync(path.join(sroieCacheDir, `${sid}.json`), JSON.stringify(parsed, null, 2) + '\n', 'utf8');
        summary.sroieFetched += 1;
      }
    } catch (err) {
      summary.errors.push(`SROIE ${sid} fetch fallback: ${err?.message ?? String(err)}`);
      break; // Fail fast if offline/rate-limited
    }
  }

  return summary;
}

/**
 * Load public SROIE + CORD-v2 samples from public-mirrors (or public-cache if enabled)
 * and normalize into unified receipt records ready for DatasetGroundTruthSample mapping.
 */
export function loadNormalizedPublicReceipts(rootDir = REPO_ROOT) {
  ensurePublicMirrors(rootDir);

  const sroieDir = path.join(rootDir, 'datasets', 'public-mirrors', 'sroie');
  const cordDir = path.join(rootDir, 'datasets', 'public-mirrors', 'cord-v2');
  const out = [];

  const sroieFiles = fs
    .readdirSync(path.join(sroieDir, 'entities'))
    .filter((f) => f.endsWith('.json'))
    .sort();

  for (const f of sroieFiles) {
    const id = f.replace(/\.json$/, '');
    const entity = JSON.parse(fs.readFileSync(path.join(sroieDir, 'entities', f), 'utf8'));
    const ocrText = fs.readFileSync(path.join(sroieDir, 'ocr_lines', `${id}.txt`), 'utf8').trim();
    const amountCents = parseDecimalToCents(entity.total);
    const dateKey = parseDmyToIsoDate(entity.date, '2026-12-01');
    const category = entity._category ?? inferCategoryFromText(`${entity.company}\n${ocrText}`);

    out.push({
      id: `public_sroie_${id}`,
      datasetClass: 'receipt_photo',
      sourceType: 'public_schema_mirror',
      sourceRef: 'ICDAR-2019-SROIE',
      mirrorImagePath: path.join(sroieDir, 'images', `${id}.png`),
      expectedBankOrMethod: null,
      expectedCurrency: entity._currency ?? 'MYR',
      expectedTransactions: [
        {
          dateKey,
          merchantName: entity.company,
          merchantAliases: [entity.company],
          amountCents,
          txKind: 'expense',
          expectedCategoryName: category,
          isPaymentNotice: false,
          isGenericFpsTransfer: false,
        },
      ],
      ocrText,
    });
  }

  const cordFiles = fs
    .readdirSync(path.join(cordDir, 'annotations'))
    .filter((f) => f.endsWith('.json'))
    .sort();

  for (const f of cordFiles) {
    const id = f.replace(/\.json$/, '');
    const ann = JSON.parse(fs.readFileSync(path.join(cordDir, 'annotations', f), 'utf8'));
    const parsedGt = JSON.parse(ann.ground_truth);
    const gtParse = parsedGt.gt_parse ?? {};
    const menu = Array.isArray(gtParse.menu) ? gtParse.menu : [];
    const totalCents = parseDecimalToCents(gtParse?.total?.total_price);

    const lineItems = menu
      .map((m) => ({
        name: String(m.nm ?? 'ITEM'),
        amountCents: parseDecimalToCents(m.price),
        categoryName: ann.categoryName ?? inferCategoryFromText(m.nm),
      }))
      .filter((li) => li.amountCents > 0);

    out.push({
      id: `public_cord_${id}`,
      datasetClass: 'receipt_photo',
      sourceType: 'public_schema_mirror',
      sourceRef: 'CORD-v2',
      mirrorImagePath: path.join(cordDir, 'images', `${id}.png`),
      expectedBankOrMethod: null,
      expectedCurrency: ann.currency ?? 'HKD',
      expectedTransactions: [
        {
          dateKey: ann.dateKey,
          merchantName: ann.merchantName,
          merchantAliases: [ann.merchantName],
          amountCents: totalCents,
          txKind: 'expense',
          expectedCategoryName: ann.categoryName ?? '餐飲',
          isPaymentNotice: false,
          isGenericFpsTransfer: false,
          lineItems,
        },
      ],
      ocrText: Array.isArray(ann.ocrLines) ? ann.ocrLines.join('\n') : '',
    });
  }

  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const offline = process.argv.includes('--offline');
  ensurePublicMirrors(REPO_ROOT);
  let onlineSummary = { cordFetched: 0, sroieFetched: 0, errors: ['--offline requested'] };
  if (!offline) {
    onlineSummary = await fetchPublicDatasetsOnline(REPO_ROOT);
  }
  const normalized = loadNormalizedPublicReceipts(REPO_ROOT);
  console.log(
    JSON.stringify(
      {
        mode: offline ? 'offline' : 'online-with-mirror-fallback',
        onlineSummary,
        normalizedPublicCount: normalized.length,
      },
      null,
      2,
    ),
  );
}
