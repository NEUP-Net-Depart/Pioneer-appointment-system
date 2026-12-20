import type { Query } from '@tanstack/react-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { failureFrom } from '../../../shared/api-types.ts';
import { ActivityContext, api } from './ui';
import type { Appointment, Verification } from './types';
import { intakeUpload, type PhotoSide } from './intake-upload';

function photosAdded(previous: Appointment, current: Appointment) {
  const added = (['frontPhotoId', 'backPhotoId'] as const).filter(
    (key) => !previous[key] && current[key]
  );
  const revisionDelta = current.revision - previous.revision;
  const ignored = new Set([
    'revision',
    'serverNow',
    'photoDeferredBy',
    'canSupplement',
    'repairHistory',
    'customerHistory',
    'original',
    'intake',
    ...added
  ]);
  const keys = Object.keys({ ...previous, ...current }) as (keyof Appointment)[];
  return (
    !!previous.receivedAt &&
    revisionDelta > 0 &&
    revisionDelta <= added.length &&
    current.status === 'booked' &&
    current.canStart &&
    !current.assignedMemberId &&
    keys.every((key) => ignored.has(key) || previous[key] === current[key])
  );
}

function matchesOperation(path: string, body: Record<string, unknown>, latest: Appointment) {
  if (path === 'receive') return latest.receivedBy === sessionStorage.getItem('pioneerAccount');
  if (path === 'transfer' || body.status === 'in_progress')
    return (
      latest.status === 'in_progress' &&
      !!latest.assignedMemberId &&
      latest.assignedMemberId === sessionStorage.getItem('pioneerMemberId')
    );
  return (
    latest.status === 'completed' &&
    latest.outcome === body.outcome &&
    latest.repairNote === body.repairNote
  );
}

function reviewMessage(previous: Appointment, latest: Appointment, hasPhotos: boolean) {
  if (latest.status === 'in_progress' && latest.assignedToName)
    return latest.canTransfer
      ? `${latest.assignedToName}正在维修。如需接手，请先确认已拿到设备。`
      : `当前主修为${latest.assignedToName}，请核对后再提交。`;
  if (latest.status === 'completed') return '工单已完结，请查看本次维修结果。';
  if (latest.status !== 'booked') return '当前工单已结束，无法接收设备。';
  if (!previous.receivedAt && latest.receivedAt)
    return latest.canStart ? '设备已接收，直接点「开始维修」即可。' : '设备已接收，无需重复操作。';
  const change =
    previous.deviceModel !== latest.deviceModel && latest.deviceModel
      ? `型号已改为 ${latest.deviceModel}`
      : '工单资料已更新';
  return `${change}，核对后重试。${hasPhotos ? '照片无需重传。' : ''}`;
}

export function useRepair({ id, boardRevision }: { id: string; boardRevision?: number }) {
  const client = useQueryClient();
  const detailPath = `/api/field/appointments/${encodeURIComponent(id)}`;
  const queryKey = [detailPath];
  const active = useContext(ActivityContext);
  const result = useQuery<Appointment>({
    queryKey,
    enabled: active,
    staleTime: 0,
    refetchInterval: false,
    refetchOnWindowFocus: false
  });
  const item = result.isFetchedAfterMount && !result.isError ? result.data : undefined;
  const initialized = useRef(false);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [waitingForPhotos, setWaitingForPhotos] = useState(false);
  const skipWaiting = useRef<(() => void) | null>(null);
  const actionRunning = useRef(false);
  const { refetch } = result;
  useEffect(() => {
    if (active && !busy && item && boardRevision !== undefined && boardRevision > item.revision)
      void refetch({ cancelRefetch: false });
  }, [active, busy, item?.revision, boardRevision, refetch]);
  const photoTask = useMemo(
    () =>
      intakeUpload(id, () => {
        void load().catch(() => {});
      }),
    [id, client]
  );
  const photoState = useSyncExternalStore(photoTask.subscribe, photoTask.snapshot);
  const { files, uploaded } = photoState;
  const [draft, setDraft] = useState<{ revision: number; values: Verification }>();
  const verification =
    draft && draft.revision === item?.revision
      ? draft.values
      : {
          brand: item?.brand || '',
          series: item?.series || '',
          model: item?.deviceModel || '',
          warranty: item?.warranty || 'unknown',
          liquidMetal: item?.liquidMetal || 'unknown',
          note: ''
        };
  const [note, setNote] = useState(''),
    [outcome, setOutcome] = useState('');
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const pending = useRef<{ signature: string; requestId: string } | null>(null);
  async function load(includeDetail = true) {
    const affected = {
      predicate: (query: Query) =>
        [
          '/api/appointments',
          '/api/appointments/counts',
          '/api/appointments/overview',
          '/api/field/home',
          '/api/field/board',
          '/api/field/member-repairs',
          '/api/stats/summary',
          '/api/attendance/workload',
          '/api/attendance/day'
        ].includes(query.queryKey[0] as string) ||
        String(query.queryKey[0] as string).startsWith(
          `/api/appointments/${encodeURIComponent(id)}/`
        ) ||
        (includeDetail && query.queryKey[0] === detailPath)
    };
    await client.cancelQueries(affected);
    await client.invalidateQueries(affected);
  }
  useEffect(() => {
    if (!item || initialized.current) return;
    initialized.current = true;
    setNote(item.repairNote || '');
    setOutcome(item.outcome || '');
    photoTask.seed(item);
  }, [item]);
  useEffect(() => {
    // A receipt may succeed even if its response was lost. A fresh detail
    // read can still enable association of this session's pending photos.
    if (item?.receivedAt) photoTask.confirmed(item);
  }, [item, photoTask]);
  useEffect(() => {
    const urls = Object.fromEntries(
      Object.entries(files).map(([side, file]) => [side, URL.createObjectURL(file)])
    );
    setPreviews(urls);
    return () => Object.values(urls).forEach(URL.revokeObjectURL);
  }, [files]);
  function operation(body: Record<string, unknown>) {
    const signature = JSON.stringify(body);
    if (pending.current?.signature !== signature)
      pending.current = { signature, requestId: crypto.randomUUID() };
    return { ...body, requestId: pending.current.requestId };
  }
  async function publish(updated: Appointment) {
    await client.cancelQueries({ queryKey, exact: true });
    client.setQueryData<Appointment>(queryKey, (previous) =>
      previous && previous.revision > updated.revision ? previous : updated
    );
    void load(false);
  }
  async function send(path: string, body: Record<string, unknown>, method = 'POST') {
    if (!item) throw new Error('工单详情尚未加载');
    const token = sessionStorage.getItem('pioneerToken');
    const checkSession = () => {
      if (!token || sessionStorage.getItem('pioneerToken') !== token)
        throw new Error('登录状态已改变，请重新打开工单');
    };
    let order = item;
    for (;;) {
      checkSession();
      let updated: Appointment;
      try {
        updated = await api<Appointment>(`/api/appointments/${encodeURIComponent(id)}/${path}`, {
          method,
          timeoutMs: 15000,
          body: operation({ ...body, revision: order.revision })
        });
      } catch (failure) {
        const { status } = failureFrom(failure);
        if (status && status !== 409 && status < 500) throw failure;
        checkSession();
        const latest = await api<Appointment>(detailPath, { timeoutMs: 15000 }).catch(() => null);
        checkSession();
        if (!latest)
          throw new Error('无法确认提交结果。请联网后重新打开工单，查看状态和主修。', {
            cause: failure
          });
        if (status === 409 && body.status === 'in_progress' && photosAdded(order, latest)) {
          order = latest;
          continue;
        }
        await publish(latest);
        if (latest.revision <= order.revision) {
          if (status === 409) throw failure;
          const retry =
            body.frontPhotoId && body.backPhotoId ? '请重试，照片无需重传。' : '请重试。';
          throw new Error(`提交中断，工单尚未更新。${retry}`, { cause: failure });
        }
        if (status !== 409 && matchesOperation(path, body, latest)) return latest;
        throw new Error(reviewMessage(order, latest, !!body.frontPhotoId && !!body.backPhotoId), {
          cause: failure
        });
      }
      checkSession();
      await publish(updated);
      return updated;
    }
  }
  async function run(action: () => Promise<unknown>) {
    if (actionRunning.current) return false;
    actionRunning.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (failure) {
      const message = failureFrom(failure).message;
      if (message !== photoTask.snapshot().error) setError(message);
      return false;
    } finally {
      actionRunning.current = false;
      skipWaiting.current = null;
      setWaitingForPhotos(false);
      setBusy(false);
    }
  }
  async function waitForPhotos(action: () => Promise<unknown>) {
    const skip = new Promise<boolean>((resolve) => {
      skipWaiting.current = () => resolve(true);
    });
    setWaitingForPhotos(true);
    try {
      return await Promise.race([action().then(() => false), skip]);
    } finally {
      skipWaiting.current = null;
      setWaitingForPhotos(false);
    }
  }
  const start = (receiveOnly = false, defer = false) =>
    run(async () => {
      if (!item) return;
      let skipped = false;
      if (!item.receivedAt) {
        if (defer) {
          if (!photoTask.snapshot().canSkip) return;
          skipped = true;
        } else {
          skipped = await waitForPhotos(() => photoTask.upload());
          if (!skipped && photoTask.snapshot().error) throw new Error(photoTask.snapshot().error);
        }
      }
      const photoData = item.receivedAt
        ? {}
        : {
            ...photoTask.photoIds(),
            ...(skipped ? { photosCaptured: true, uploadTimedOut: true } : {})
          };
      const updated = await send(
        receiveOnly ? 'receive' : 'status',
        {
          ...photoData,
          ...(!item.receivedAt ? { verification } : {}),
          ...(!receiveOnly ? { status: 'in_progress' } : {})
        },
        receiveOnly ? 'POST' : 'PATCH'
      );
      photoTask.confirmed(updated);
    });
  const supplement = () => run(() => waitForPhotos(() => photoTask.supplement()));
  const finish = () =>
    run(() => send('status', { status: 'completed', outcome, repairNote: note.trim() }, 'PATCH'));
  const correct = () =>
    run(() => send('correction', { outcome, repairNote: note.trim() }, 'PATCH'));
  const handoff = () => run(() => send('transfer', { receivedDevice: true }));
  return {
    item,
    error: result.isError ? '工单加载失败，请重新打开' : error,
    uploadError: photoState.error,
    busy,
    canSkip: photoState.canSkip,
    waitingForPhotos,
    photoBusy: photoState.uploading || photoState.linking,
    photoProgress: photoState.progress,
    skip: () => {
      if (photoTask.snapshot().canSkip) skipWaiting.current?.();
    },
    verification,
    setVerification(values: Verification) {
      if (item) setDraft({ revision: item.revision, values });
    },
    note,
    setNote,
    outcome,
    setOutcome,
    files,
    uploaded,
    previews,
    onFile(side: PhotoSide, file: File) {
      setError('');
      photoTask.select(side, file);
    },
    load,
    start,
    supplement,
    finish,
    correct,
    handoff
  };
}
