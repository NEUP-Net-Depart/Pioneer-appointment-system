// Product series are stored as display text on each appointment. Updating this
// catalog changes future choices only and never rewrites historical records.
export const PRODUCT_SERIES_BY_BRAND = {
  联想: ['拯救者', '斗战者', '小新', 'YOGA'],
  华硕: ['天选', '灵耀', '无畏', '破晓', 'a豆', 'ProArt'],
  ROG: ['枪神', '魔霸', '幻'],
  惠普: ['暗影精灵', '光影精灵', '战', '星 Book'],
  机械革命: ['苍龙', '翼龙', '蛟龙', '耀世', '旷世', '星耀', '无界', '极光'],
  荣耀: ['Win', 'MagicBook Art', 'MagicBook Pro', 'MagicBook 数字', 'X / X Plus'],
  小米: ['Xiaomi Book', 'Redmi Book'],
  Apple: ['MacBook Air', 'MacBook Pro'],
  宏碁: ['暗影骑士', '掠夺者', '非凡'],
  Dell: ['游匣 G', 'XPS', '灵越 Inspiron', 'Latitude']
} as const satisfies Readonly<Record<string, readonly string[]>>;

export function productSeriesForBrand(brand: unknown): readonly string[] {
  return PRODUCT_SERIES_BY_BRAND[String(brand ?? '').trim() as keyof typeof PRODUCT_SERIES_BY_BRAND] || [];
}

export function isProductSeriesForBrand(brand: unknown, series: unknown) {
  const value = String(series ?? '').trim();
  return !value || productSeriesForBrand(brand).includes(value);
}
