import { apiJson } from '../../shared/api.ts';
import { archiveTime, type ExportPage } from '../../shared/archive.ts';

export async function downloadArchive(
  kind: 'appointments' | 'attendance',
  filters: Record<string, unknown>,
  title: string,
  range: string,
  signal: AbortSignal,
  progress: (count: number) => void
) {
  let worker: Worker | undefined;
  const token = sessionStorage.getItem('pioneerToken');
  const checkSession = () => {
    signal.throwIfAborted();
    if (!token || token !== sessionStorage.getItem('pioneerToken'))
      throw new Error('账号已变化，请重新导出');
  };
  let page: ExportPage | undefined;
  let count = 0;
  const seen = new Set<string>();
  try {
    do {
      checkSession();
      const next: ExportPage = await apiJson<ExportPage>(
        kind === 'appointments' ? '/api/export/appointments' : '/api/export/attendance',
        {
          method: 'POST',
          signal,
          timeoutMs: 60000,
          json: {
            ...filters,
            ...(page ? { cursor: page.cursor, scope: page.scope, asOf: page.asOf } : {})
          }
        }
      );
      checkSession();
      if (
        (page && (page.scope !== next.scope || page.asOf !== next.asOf)) ||
        next.sheets.length !== (kind === 'appointments' ? 4 : 3) ||
        (next.cursor !== null && (!next.cursor || seen.has(JSON.stringify(next.cursor))))
      )
        throw new Error('导出数据不完整，请重试');
      if (next.cursor) seen.add(JSON.stringify(next.cursor));
      page = next;
      count += next.sheets[0].rows.length;
      if (!count && !next.cursor) throw new Error('没有符合条件的记录，请调整筛选范围');
      progress(count);
      const file = await new Promise<Blob | null>((resolve, reject) => {
        worker ??= new Worker(new URL('./archive-worker.ts', import.meta.url), { type: 'module' });
        const abort = () => reject(new Error('已取消'));
        signal.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(
          () => reject(new Error('生成文件超时，请缩小导出范围后重试')),
          60000
        );
        worker.onerror = () => {
          clearTimeout(timer);
          reject(new Error('无法生成文件，请缩小导出范围后重试'));
        };
        worker.onmessage = ({ data }) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', abort);
          if (data.error) reject(new Error(data.error));
          else resolve(data.file);
        };
        worker.postMessage({
          sheets: next.sheets,
          description: range + ' · 导出于 ' + archiveTime(next.asOf),
          final: next.cursor === null
        });
      });
      checkSession();
      if (!next.cursor) {
        if (!file?.size) throw new Error('文件生成失败，请重试');
        const url = URL.createObjectURL(file);
        const link = document.createElement('a');
        link.setAttribute('data-track', 'staff.archive.download');
        link.href = url;
        link.download = title + '_' + archiveTime(next.asOf).slice(0, 10) + '.xlsx';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    } while (page.cursor);
  } finally {
    worker?.terminate();
  }
}
