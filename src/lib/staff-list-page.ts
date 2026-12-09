import { fail } from './http.ts';
import { stringField } from './validation.ts';

export const STAFF_LIST_PAGE_SIZE = 50;

export function staffListQuery(input: Record<string, unknown>, cursorFields: number) {
  const q = stringField(input.q, '搜索词', 120);
  const cursor = stringField(input.cursor, '分页游标', 2048);
  if (!cursor) return { q, after: [] as string[] };
  try {
    const parts: unknown = JSON.parse(decodeURIComponent(cursor));
    if (
      !Array.isArray(parts) ||
      parts.length !== cursorFields ||
      !parts.every((part) => typeof part === 'string' && part.length <= 160) ||
      !parts.at(-1)
    )
      throw new Error('Invalid cursor');
    return { q, after: parts as string[] };
  } catch {
    return fail(400, '分页游标不正确');
  }
}

export function staffListPage<Item>(rows: Item[], cursor: (item: Item) => string[]) {
  const items = rows.slice(0, STAFF_LIST_PAGE_SIZE);
  return {
    items,
    nextCursor:
      rows.length > STAFF_LIST_PAGE_SIZE
        ? encodeURIComponent(JSON.stringify(cursor(items[items.length - 1])))
        : null
  };
}
