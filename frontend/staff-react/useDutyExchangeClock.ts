import { useEffect, useState } from 'react';
import { dutyExchangeDeadline } from '../../shared/duty.ts';
import { addDays, dateKey } from '../../shared/time.ts';

export function useDutyExchangeClock(active: boolean) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const sync = () => {
      clearTimeout(timer);
      const current = new Date();
      const day = dateKey(current);
      const cutoff = Date.parse(dutyExchangeDeadline(day, day));
      const next =
        cutoff > current.getTime() ? cutoff : Date.parse(`${addDays(day, 1)}T00:00:00+08:00`);
      setNow(current);
      timer = setTimeout(sync, next - current.getTime());
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', sync);
    };
  }, [active]);
  return now;
}
