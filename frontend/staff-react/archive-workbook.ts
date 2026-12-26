import { Zip, ZipDeflate, strToU8 } from 'fflate';
import type { ExportSheet, ExportCell } from '../../shared/archive.ts';
import { column, cell } from './report-xlsx.ts';

const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
const officeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
const styles = `<styleSheet xmlns="${sheetNs}">
<fonts count="2"><font><sz val="11"/><name val="微软雅黑"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="微软雅黑"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF18212C"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" horizontal="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function width(label: string) {
  if (/描述|备注|说明|修改前|修改后|原因/.test(label)) return 46;
  if (/编号|联系方式|邮箱|地点|序列号|型号/.test(label)) return 32;
  if (/时间|账号|部门|职位|身份/.test(label)) return 24;
  return 17;
}

function xmlValue(value: ExportCell) {
  if (typeof value !== 'string') return value;
  if (value.length > 32767) throw new Error('字段超出 Excel 单元格长度限制');
  return Array.from(value)
    .filter((char) => char >= ' ' || [9, 10, 13].includes(char.charCodeAt(0)))
    .join('')
    .replace(/_x([0-9a-f]{4})_/gi, '_x005F_x$1_');
}

export function archiveWorkbook(tables: ExportSheet[], description: string) {
  const chunks: BlobPart[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(new Uint8Array(chunk));
  });
  function file(name: string, content: string) {
    const stream = new ZipDeflate(name, { level: 4 });
    zip.add(stream);
    stream.push(strToU8(content), true);
  }
  const tags = (render: (id: number, name: string) => string) =>
    tables.map((table, index) => render(index + 1, table.name)).join('');
  file(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${officeType}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${officeType}styles+xml"/>` +
      tags(
        (id) =>
          '<Override PartName="/xl/worksheets/sheet' +
          id +
          '.xml" ContentType="' +
          officeType +
          'worksheet+xml"/>'
      ) +
      '</Types>'
  );
  file(
    '_rels/.rels',
    '<Relationships xmlns="' +
      packageNs +
      '"><Relationship Id="rId1" Type="' +
      relNs +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  );
  file(
    'xl/workbook.xml',
    '<workbook xmlns="' +
      sheetNs +
      '" xmlns:r="' +
      relNs +
      '"><sheets>' +
      tags((id, name) => '<sheet name="' + name + '" sheetId="' + id + '" r:id="rId' + id + '"/>') +
      '</sheets></workbook>'
  );
  file(
    'xl/_rels/workbook.xml.rels',
    '<Relationships xmlns="' +
      packageNs +
      '">' +
      tags(
        (id) =>
          '<Relationship Id="rId' +
          id +
          '" Type="' +
          relNs +
          '/worksheet" Target="worksheets/sheet' +
          id +
          '.xml"/>'
      ) +
      '<Relationship Id="styles" Type="' +
      relNs +
      '/styles" Target="styles.xml"/></Relationships>'
  );
  file('xl/styles.xml', styles);
  const writers = tables.map(({ headers, name }, index) => {
    if (!/^[一-龥]+$/.test(name)) throw new Error('工作表名无效');
    const stream = new ZipDeflate('xl/worksheets/sheet' + (index + 1) + '.xml', { level: 4 });
    zip.add(stream);
    const last = column(headers.length);
    const cols = headers
      .map(
        (header, col) =>
          '<col min="' +
          (col + 1) +
          '" max="' +
          (col + 1) +
          '" width="' +
          width(header) +
          '" customWidth="1"/>'
      )
      .join('');
    stream.push(
      strToU8(
        '<worksheet xmlns="' +
          sheetNs +
          '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="2" xSplit="2" topLeftCell="C3" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="23"/><cols>' +
          cols +
          '</cols><sheetData><row r="1" ht="25" customHeight="1">' +
          cell(1, 1, xmlValue(description)) +
          '</row><row r="2" ht="27" customHeight="1">' +
          headers.map((title, col) => cell(2, col + 1, title, 1)).join('') +
          '</row>'
      )
    );
    let number = 2;
    return (sheet: ExportSheet, final: boolean) => {
      if (name !== sheet.name || headers.join() !== sheet.headers.join())
        throw new Error('导出字段已变化，请重新导出');
      let xml = '';
      for (const row of sheet.rows) {
        if (++number > 1048576 || row.length !== headers.length)
          throw new Error('工作表数据异常或超出行数限制');
        xml +=
          '<row r="' +
          number +
          '">' +
          row
            .map((value, col) =>
              cell(number, col + 1, xmlValue(value), headers[col] === '出勤率' ? 3 : 2)
            )
            .join('') +
          '</row>';
        if (xml.length > 65536) {
          stream.push(strToU8(xml));
          xml = '';
        }
      }
      if (final)
        xml +=
          '</sheetData><autoFilter ref="A2:' +
          last +
          number +
          '"/><mergeCells count="1"><mergeCell ref="A1:' +
          last +
          '1"/></mergeCells></worksheet>';
      stream.push(strToU8(xml), final);
    };
  });
  return (sheets: ExportSheet[], final: boolean) => {
    if (sheets.length !== writers.length) throw new Error('工作表不完整');
    writers.forEach((write, index) => write(sheets[index], final));
    if (!final) return null;
    zip.end();
    return new Blob(chunks, { type: officeType + 'sheet' });
  };
}
