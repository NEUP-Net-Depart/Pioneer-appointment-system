import { useEffect, useState } from 'react';
import { dutyExchangeDeadline } from '../../shared/duty.ts';
import { dateKey, expirationDeadline } from '../../shared/time.ts';

export function useDutyExchangeClock(active: boolean) {
  return useDutyClock(active, true);
}

export function useDutyDay(active: boolean) {
  return dateKey(useDutyClock(active, false));
}

function useDutyClock(active: boolean, includeExchangeDeadline: boolean) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const sync = () => {
      clearTimeout(timer);
      const current = new Date();
      const day = dateKey(current);
      const cutoff = includeExchangeDeadline ? Date.parse(dutyExchangeDeadline(day, day)) : 0;
      const next = cutoff > current.getTime() ? cutoff : Date.parse(expirationDeadline(day));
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
  }, [active, includeExchangeDeadline]);
  return now;
}
