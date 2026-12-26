import type { ExportSheet } from '../../shared/archive.ts';
import { archiveWorkbook } from './archive-workbook.ts';

let write: ReturnType<typeof archiveWorkbook> | undefined;
self.onmessage = ({
  data
}: MessageEvent<{ sheets: ExportSheet[]; description: string; final: boolean }>) => {
  try {
    write ??= archiveWorkbook(data.sheets, data.description);
    self.postMessage({ file: write(data.sheets, data.final) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '生成文件失败' });
  }
};
