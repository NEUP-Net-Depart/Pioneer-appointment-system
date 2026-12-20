import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { useContext, useState } from 'react';
import type { PageResponse } from '../../shared/api-types.ts';
import type { MemberRepairDto } from '../../shared/appointment-types.ts';
import { formatInstant } from '../../shared/time.ts';
import { Repair } from './field/Repair';
import { ActivityContext, Notice, Status } from './field/ui';

export function MemberRepairs({
  memberId,
  campusId,
  month
}: {
  memberId: string;
  campusId?: string;
  month?: string;
}) {
  const [selected, setSelected] = useState('');
  const result = useInfiniteQuery<PageResponse<MemberRepairDto>>({
    queryKey: [
      '/api/field/member-repairs',
      { memberId, ...(campusId && { campusId }), ...(month && { month }) }
    ],
    enabled: useContext(ActivityContext),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor || undefined,
    refetchInterval: false
  });
  const items = result.data?.pages.flatMap((page) => page.items) || [];
  return (
    <section className="member-repairs" aria-label="维修工单记录">
      {result.isPending && <p role="status">正在读取工单…</p>}
      <Notice>{result.error?.message}</Notice>
      {result.data && !items.length && <p className="field-muted">暂无接单记录</p>}
      {items.map((item) => (
        <button
          key={item.id}
          className="member-repair-row"
          type="button"
          data-track="staff.memberrepairs.open"
          onClick={() => setSelected(item.id)}
        >
          <span>
            <strong>
              {[item.brand, item.deviceModel || item.deviceType].filter(Boolean).join(' ')} ·{' '}
              {item.faultType}
            </strong>
            <small>
              {formatInstant(item.handledAt)} · {item.campus}
            </small>
            <small>{item.id}</small>
          </span>
          <Status value={item.status} outcome={item.outcome} />
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      ))}
      {(result.hasNextPage || result.error) && (
        <button
          type="button"
          data-track="staff.memberrepairs.more"
          disabled={result.isFetching}
          onClick={() =>
            result.error && !result.isFetchNextPageError ? result.refetch() : result.fetchNextPage()
          }
        >
          {result.error ? '重试读取' : '加载更多工单'}
        </button>
      )}
      {selected && (
        <Repair
          key={selected}
          id={selected}
          onClose={() => setSelected('')}
          sidePanel
          hideWarrantyLookup
        />
      )}
    </section>
  );
}
