import type { AttendanceMatrix, VolunteerReport } from '../../shared/attendance-types.ts';

type CellValue = string | number | null | undefined;
type SheetCell = { value: CellValue; style: number };
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { addDays } from '../../shared/time.ts';

const escapeXml = (value: CellValue) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character] ??
      character
  );

function column(number: number) {
  let result = '';
  for (let value = number; value; value = Math.floor((value - 1) / 26))
    result = String.fromCharCode(65 + ((value - 1) % 26)) + result;
  return result;
}

function cell(row: number, index: number, value: CellValue, style = 0) {
  const ref = `${column(index)}${row}`;
  if (typeof value === 'number' && Number.isFinite(value))
    return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
}

const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
 <fonts count="3"><font><sz val="11"/><name val="宋体"/></font><font><b/><sz val="20"/><name val="宋体"/></font><font><b/><sz val="11"/><name val="宋体"/></font></fonts>
 <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
 <borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/></border></borders>
 <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
 <cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  <xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
 </cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function workbook(sheetRows: SheetCell[][], widths: number[], merges: string[], printEnd: number) {
  const rowsXml = sheetRows
    .map((values, rowIndex: number) => {
      const number = rowIndex + 1;
      const height = number === 1 ? 34.8 : number === 2 ? 18.6 : 17.4;
      const cells = values.map((entry, index: number) =>
        cell(
          number,
          index + 1,
          entry.value,
          entry.style ?? (number === 1 ? 1 : number === 2 ? 2 : number === 3 ? 3 : 4)
        )
      );
      return `<row r="${number}" ht="${height}" customHeight="1">${cells.join('')}</row>`;
    })
    .join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="17.4"/><cols>${widths
    .map(
      (width, index: number) =>
        `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`
    )
    .join('')}</cols>
<sheetData>${rowsXml}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : ''}
<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/></worksheet>`;
  const files = {
    '[Content_Types].xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
    ),
    'xl/workbook.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Sheet1!$A$1:$${column(printEnd)}$${sheetRows.length}</definedName></definedNames></workbook>`
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
    ),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
    'xl/styles.xml': strToU8(styles)
  };
  return zipSync(files, { level: 6 });
}

const text = (value: CellValue, style: number) => ({ value, style });

function replaceTemplateCell(row: string, reference: string, value: CellValue, kind = 'text') {
  const pattern = new RegExp(`<c r="${reference}"([^>]*?)(?:\\/>|>[^]*?<\\/c>)`);
  let found = false;
  const result = row.replace(pattern, (_original, attributes) => {
    found = true;
    const style = attributes.match(/\bs="(\d+)"/)?.[1];
    if (!style) throw new Error(`志愿登记表模板缺少 ${reference} 的样式`);
    const content =
      kind === 'number' || kind === 'shared'
        ? `<v>${value}</v>`
        : `<is><t>${escapeXml(value)}</t></is>`;
    const type = kind === 'text' ? ' t="inlineStr"' : kind === 'shared' ? ' t="s"' : '';
    return `<c r="${reference}" s="${style}"${type}>${content}</c>`;
  });
  if (!found) throw new Error(`志愿登记表模板缺少 ${reference}`);
  return result;
}

export function volunteerWorkbook(
  month: string,
  week: {
    weekStart: string;
    rows: { college?: string; name?: string; studentId?: string; hours?: number }[];
  },
  templateBytes: Uint8Array
) {
  if (!templateBytes) throw new Error('志愿登记表模板未加载');
  const [year, monthNumber] = month.split('-').map(Number);
  const dayText = (date: string) => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
  const duration = `${year}年${dayText(week.weekStart)}-${dayText(addDays(week.weekStart, 4))}`;
  if (week.rows.length > 601) throw new Error('单周人员超过模板可容纳的 601 行');
  const files = unzipSync(templateBytes);
  const sheetPath = 'xl/worksheets/sheet1.xml';
  let sheet = strFromU8(files[sheetPath]);
  sheet = replaceTemplateCell(sheet, 'A1', `信息采集表（${year}年${monthNumber}月）`);
  const rows = new Map(
    [...sheet.matchAll(/<row r="(\d+)"[^>]*?(?:\/>|>[^]*?<\/row>)/g)].map(([row, number]) => [
      Number(number),
      row
    ])
  );
  const templateRow = rows.get(4);
  if (!templateRow) throw new Error('志愿登记表模板行结构无效');
  for (const number of rows.keys()) if (number > 3) rows.delete(number);

  const people = [...week.rows].sort((left, right) => {
    const first = left.college?.trim() || '';
    const second = right.college?.trim() || '';
    return Number(!first) - Number(!second) || first.localeCompare(second, 'zh-CN');
  });
  for (let index = 0; index < Math.max(1, people.length); index += 1) {
    const number = index + 4;
    let row = templateRow
      .replace('<row r="4"', `<row r="${number}"`)
      .replace(/r="([A-O])4"/g, (_ref, col) => `r="${col}${number}"`);
    if (!row) throw new Error(`志愿登记表模板缺少第 ${number} 行`);
    const person = people[index];
    const values: [column: string, value: CellValue, kind?: string][] = [
      ['A', person?.college],
      ['B', person?.name],
      ['C', person?.studentId],
      ['D', '先锋维修志愿服务'],
      ['E', person?.hours, 'number'],
      ['F', '共青团东北大学委员会'],
      ['G', '东北大学先锋网络中心'],
      ['H', '送温暖献爱心志愿服务'],
      ['I', duration]
    ];
    for (const [col, value, kind] of values) {
      row = replaceTemplateCell(
        row,
        `${col}${number}`,
        person ? value : '',
        person ? kind : 'text'
      );
    }
    rows.set(number, row);
  }
  sheet = sheet.replace(
    /<sheetData>[^]*?<\/sheetData>/,
    `<sheetData>${[...rows]
      .sort(([a], [b]) => a - b)
      .map(([, row]) => row)
      .join('')}</sheetData>`
  );
  files[sheetPath] = strToU8(sheet);
  const end = Math.max(4, week.rows.length + 3);
  files[sheetPath] = strToU8(
    sheet.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:J${end}"/>`)
  );
  const workbookPath = 'xl/workbook.xml';
  let source = strFromU8(files[workbookPath]);
  const printArea = `<definedName name="_xlnm.Print_Area" localSheetId="0">Sheet1!$A$1:$J$${end}</definedName>`;
  source = source.replace(
    /<definedName\b[^>]*name="_xlnm.Print_Area"[^>]*>[^]*?<\/definedName>/g,
    ''
  );
  source = source.includes('</definedNames>')
    ? source.replace('</definedNames>', `${printArea}</definedNames>`)
    : source.replace('</sheets>', `</sheets><definedNames>${printArea}</definedNames>`);
  files[workbookPath] = strToU8(source);
  return zipSync(files, { level: 6 });
}

export function attendanceMatrixWorkbook(report: AttendanceMatrix) {
  const dates = report.dates;
  const end = dates.length + 3;
  const rows = [
    [text(`${report.periodLabel || report.month} 考勤记录`, 1)],
    [text('实际签到记为1；班次结束未签到记缺勤；待签到和暂停服务分别标明；空白表示无记录', 2)],
    [
      '姓名',
      '学号',
      ...dates.map((day) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`),
      '合计'
    ].map((value) => text(value, 3))
  ];
  const merges = [`A1:${column(end)}1`, `A2:${column(end)}2`];
  let group = '';
  for (const person of report.rows) {
    const nextGroup = `${person.campus} · ${person.department}`;
    if (nextGroup !== group) {
      group = nextGroup;
      const row = rows.length + 1;
      rows.push([text(group, 2)]);
      merges.push(`A${row}:${column(end)}${row}`);
    }
    const days = new Set(person.days);
    const entries = new Map((person.entries || []).map((entry) => [entry.businessDate, entry]));
    const statusLabels = {
      absent: '缺勤',
      upcoming: '待签到',
      paused: '暂停服务'
    };
    rows.push(
      [
        person.name,
        person.studentId,
        ...dates.map((date: string) =>
          days.has(date)
            ? 1
            : statusLabels[entries.get(date)?.status as keyof typeof statusLabels] || ''
        ),
        days.size
      ].map((value) => text(value, 4))
    );
  }
  return workbook(rows, [15, 16, ...dates.map(() => 11), 12], merges, end);
}

export function volunteerZip(report: VolunteerReport, templateBytes: Uint8Array<ArrayBuffer>) {
  const files: Record<string, Uint8Array> = {};
  for (const week of report.weeks)
    for (const campus of week.campuses) {
      const [year, month] = week.weekStart.split('-').map(Number);
      const filename = `${campus.campus}先锋信息采集表${month}月${week.weekNumber}周.xlsx`;
      files[filename] = volunteerWorkbook(
        `${year}-${String(month).padStart(2, '0')}`,
        { ...week, rows: campus.rows },
        templateBytes
      );
    }
  return zipSync(files, { level: 6 });
}
