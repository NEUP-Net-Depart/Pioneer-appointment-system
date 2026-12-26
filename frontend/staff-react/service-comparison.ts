import { addDays } from '../../shared/time.ts';

export function compareDemand(
  daily: Record<string, { total: number }>,
  first: string,
  last: string
) {
  if (!first || !last || first > addDays(last, -14)) return null;
  let recent = 0;
  let previous = 0;
  for (let offset = 1; offset <= 14; offset++) {
    const count = daily[addDays(last, -offset)]?.total ?? 0;
    if (offset <= 7) recent += count;
    else previous += count;
  }
  if (!recent && !previous) return null;
  return { recent, previous, delta: recent - previous };
}
