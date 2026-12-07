/**
 * 香港常用消費分類預設圖示字典（單一真相來源，供前後端共用）
 */
export const CATEGORY_FALLBACK_ICONS: Record<string, string> = {
  餐飲: '🍜',
  交通: '🚇',
  Patsy: '💝',
  零食: '🧋',
  社交: '🍻',
  日用品: '🧻',
  生活繳費: '💡',
  水電煤及居住: '🏠',
  日用超市: '🛒',
  娛樂訂閱: '🎬',
  購物服飾: '🛍️',
  醫療保健: '💊',
  待分類: '❓',
};

/**
 * 解析分類圖示：優先使用自訂 icon，其次查表預設圖示，最後回退為 📌。
 */
export function resolveCategoryIcon(
  categoryName?: string | null,
  customIcon?: string | null,
): string {
  const trimmedCustom = customIcon?.trim();
  if (trimmedCustom) {
    return trimmedCustom;
  }
  const trimmedName = categoryName?.trim();
  if (trimmedName && CATEGORY_FALLBACK_ICONS[trimmedName]) {
    return CATEGORY_FALLBACK_ICONS[trimmedName]!;
  }
  return '📌';
}
