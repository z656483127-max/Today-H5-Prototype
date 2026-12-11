// ============================================================================
// 文件：server/tomorrow/documents/xlsx.js
// 移植自：xagent-chat/backend/internal/modules/documents/xlsx.go（620 行）
//
// 五问：
// 1. 方式（怎么做）：纯函数把结构化 sheets 渲染成 SpreadsheetML（XML），
//    交给同目录 zip.js 打成 OOXML ZIP 包（node:zlib 压缩、node:crypto CRC），
//    返回 Buffer；全程零第三方依赖、无文件 IO、不执行用户内容；公式仅做
//    外部引用黑名单校验后按 <f> 原样写入（XML 转义后）。
// 2. 类型（用什么表达）：输入 { title?: string, sheets: Sheet[] }，
//    Sheet = { name: string, header?: Cell[], rows: Cell[][],
//              columnFormats?: string[], columnWidths?: number[] }，
//    Cell = string | number | boolean | null；输出 Buffer；
//    失败一律 throw Error（中文文案，与 Go 对齐）。
// 3. 时间（何时/什么时态）：docProps/core.xml 的 created/modified 取调用时
//    UTC 并格式化为 W3CDTF（仅标记，不参与业务判断）；date 列按 Excel 1900
//    日期系统换算为序列号（UTC 解析，精确到分钟，同 Go 的 6 种 layout）。
// 4. 权重（硬约束/优先级）：先校验后渲染，任何超限直接拒绝——≤20 表、
//    ≤2000 行、≤100 列、≤10 万单元格、单元格 ≤2 万字符、表名 ≤31 字符且
//    大小写不敏感唯一、列宽 ≤255；空数据拒绝；外部公式/命令注入拒绝。
// 5. 呈现（输出形态）：[Content_Types].xml、_rels/.rels、docProps/core.xml、
//    docProps/app.xml、xl/workbook.xml、xl/_rels/workbook.xml.rels、
//    xl/styles.xml、xl/worksheets/sheetN.xml；单元格类型：字符串 inlineStr、
//    数字 <v>（绝不写成字符串）、布尔 t="b"、公式 <f>、日期数字+日期样式；
//    样式表 7 个 cellXfs：0 默认 / 1 表头 / 2 文本 / 3 数字 / 4 货币 /
//    5 百分比 / 6 日期。
//
// 依赖接口约定（同 agent 2，documents/zip.js 与 documents/ooxml.js）：
//   zip.js  -> writeZip(parts: Array<{name, content: string}>) => Buffer
//              （另有 createZip 别名 / default 导出，本文件按序探测）
//   ooxml.js -> officeRootRelsXML(target) / corePropsXML(title) /
//               appPropsXML(application) / escapeXMLText(text)
//              （任一缺失时本文件用等价内联实现降级路径，保证接口变化不破坏渲染；TODO 2026-12-11, owner: 文档线——ooxml 稳定后删副本）
// ============================================================================
import * as ooxml from './ooxml.js';
import * as zip from './zip.js';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const XLSX_EXTENSION = 'xlsx';

// 与 Go const 块一一对应（上限只增不降）。
export const XLSX_LIMITS = Object.freeze({
  maxSheets: 20,
  maxRows: 2000,
  maxCols: 100,
  maxCells: 100000,
  maxCellChars: 20000,
  maxNameChars: 31,
  maxColumnWidth: 255,
});

const DEFAULT_TITLE = '工作簿';
const DEFAULT_ROW_HEIGHT = 15;

// ---------------------------------------------------------------------------
// 顶层入口：buildXlsx({ title, sheets }) -> Buffer
// ---------------------------------------------------------------------------
export function buildXlsx(request) {
  const { title, sheets } = normalizeRequest(request);
  if (sheets.length === 0) throw new Error('没有可写入表格的数据');
  validateSheets(sheets);
  validateFormulas(sheets);
  const named = uniqueSheetNames(sheets);

  const parts = [
    { name: '[Content_Types].xml', content: contentTypesXml(named.length) },
    { name: '_rels/.rels', content: officeRootRels('xl/workbook.xml') },
    { name: 'docProps/core.xml', content: coreProps(title) },
    { name: 'docProps/app.xml', content: appProps() },
    { name: 'xl/workbook.xml', content: workbookXml(named) },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml(named.length) },
    { name: 'xl/styles.xml', content: STYLES_XML },
  ];
  for (let i = 0; i < named.length; i += 1) {
    parts.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: sheetXml(named[i], i === 0),
    });
  }
  return createZipBuffer(parts);
}

// ---------------------------------------------------------------------------
// 输入归一化：接受 string | number | boolean | null 单元格
// ---------------------------------------------------------------------------
function normalizeRequest(request) {
  const input = request && typeof request === 'object' ? request : {};
  const rawTitle = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : DEFAULT_TITLE;
  const rawSheets = Array.isArray(input.sheets) ? input.sheets : [];
  const sheets = rawSheets.map((sheet) => {
    const source = sheet && typeof sheet === 'object' ? sheet : {};
    const header = Array.isArray(source.header) ? source.header.slice() : [];
    const rows = Array.isArray(source.rows)
      ? source.rows.map((row) => (Array.isArray(row) ? row.slice() : []))
      : [];
    const columnFormats = Array.isArray(source.columnFormats) ? source.columnFormats.slice() : [];
    const columnWidths = Array.isArray(source.columnWidths) ? source.columnWidths.slice() : [];
    return {
      name: typeof source.name === 'string' ? source.name : '',
      header,
      rows,
      formats: columnFormats,
      widths: columnWidths,
    };
  });
  return { title: rawTitle, sheets };
}

// ---------------------------------------------------------------------------
// 校验（顺序同 Go：总上限 -> 单元格字符数 -> 是否有数据）
// ---------------------------------------------------------------------------
function validateSheets(sheets) {
  const limits = XLSX_LIMITS;
  if (sheets.length > limits.maxSheets) {
    throw new Error(`工作表最多 ${limits.maxSheets} 个`);
  }
  let totalCells = 0;
  let hasData = false;
  for (const sheet of sheets) {
    const rowCount = sheet.rows.length + (sheet.header.length > 0 ? 1 : 0);
    let colCount = sheet.header.length;
    for (const row of sheet.rows) {
      if (row.length > colCount) colCount = row.length;
    }
    const label = sheet.name.trim() || '未命名工作表';
    if (rowCount > limits.maxRows) {
      throw new Error(`工作表「${label}」最多 ${limits.maxRows} 行`);
    }
    if (colCount > limits.maxCols) {
      throw new Error(`工作表「${label}」最多 ${limits.maxCols} 列`);
    }
    totalCells += rowCount * colCount;
    if (totalCells > limits.maxCells) {
      throw new Error(`表格总单元格最多 ${limits.maxCells} 个`);
    }
    checkCellLengths(label, sheet);
    if (sheetHasData(sheet)) hasData = true;
  }
  if (!hasData) throw new Error('没有可写入表格的数据');
}

function checkCellLengths(label, sheet) {
  const limit = XLSX_LIMITS.maxCellChars;
  const check = (cell) => {
    if (typeof cell === 'string' && countChars(cell) > limit) {
      throw new Error(`工作表「${label}」存在超过 ${limit} 字符的单元格`);
    }
  };
  for (const cell of sheet.header) check(cell);
  for (const row of sheet.rows) {
    for (const cell of row) check(cell);
  }
}

function sheetHasData(sheet) {
  const isData = (cell) => {
    if (typeof cell === 'number') return Number.isFinite(cell);
    if (typeof cell === 'boolean') return true;
    return typeof cell === 'string' && cell.trim() !== '';
  };
  if (sheet.header.some(isData)) return true;
  for (const row of sheet.rows) {
    if (row.some(isData)) return true;
  }
  return false;
}

// 公式安全清洗：拦截外部引用与命令型函数（CSV/公式注入面），只放行基础计算。
const BLOCKED_FORMULA_TOKENS = [
  'WEBSERVICE(', 'HYPERLINK(', 'IMAGE(', 'RTD(', 'DDE(', 'EXEC(', 'CMD(', 'SHELL(',
  'CALL(', 'REGISTER(', 'IMPORTDATA(', 'IMPORTHTML(', 'IMPORTXML(', 'IMPORTFEED(',
  'FILTERXML(', 'HTTP://', 'HTTPS://',
];

function validateFormulas(sheets) {
  const check = (cell) => {
    if (typeof cell !== 'string') return;
    const trimmed = cell.trim();
    if (!trimmed.startsWith('=') || trimmed.length <= 1) return;
    const formula = trimmed.slice(1).replace(/\s+/g, '').toUpperCase();
    if (formula.includes('[') || formula.includes(']') || formula.includes('|')) {
      throw new Error('公式包含不支持的外部引用或命令；仅支持基础计算');
    }
    for (const token of BLOCKED_FORMULA_TOKENS) {
      if (formula.includes(token)) {
        throw new Error('公式包含不支持的外部函数；仅支持基础计算');
      }
    }
  };
  for (const sheet of sheets) {
    for (const cell of sheet.header) check(cell);
    for (const row of sheet.rows) {
      for (const cell of row) check(cell);
    }
  }
}

// ---------------------------------------------------------------------------
// 工作表命名：去非法字符、31 字符截断、大小写不敏感唯一
// ---------------------------------------------------------------------------
export function sanitizeSheetName(raw, index) {
  let name = '';
  for (const char of String(raw == null ? '' : raw).trim()) {
    const code = char.codePointAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    if ('[]:*?/\\'.includes(char)) continue;
    name += char;
  }
  name = name.replace(/^'+/, '').replace(/'+$/, '').trim();
  if (name === '' || name === 'History') name = `Sheet${index + 1}`;
  const chars = Array.from(name);
  if (chars.length > XLSX_LIMITS.maxNameChars) {
    name = chars.slice(0, XLSX_LIMITS.maxNameChars).join('');
  }
  return name;
}

export function uniqueSheetNames(sheets) {
  const used = new Set();
  const out = [];
  for (let i = 0; i < sheets.length; i += 1) {
    const base = sanitizeSheetName(sheets[i].name, i);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) {
      const suffix = `_${n}`;
      const limit = Math.max(1, XLSX_LIMITS.maxNameChars - countChars(suffix));
      name = Array.from(base).slice(0, limit).join('') + suffix;
    }
    used.add(name.toLowerCase());
    out.push({ ...sheets[i], name });
  }
  return out;
}

// ---------------------------------------------------------------------------
// OOXML 部件
// ---------------------------------------------------------------------------
function contentTypesXml(sheetCount) {
  let xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  xml += '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">';
  xml += '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>';
  xml += '<Default Extension="xml" ContentType="application/xml"/>';
  xml += '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>';
  for (let i = 1; i <= sheetCount; i += 1) {
    xml += `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`;
  }
  xml += '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>';
  xml += '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>';
  xml += '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>';
  xml += '</Types>';
  return xml;
}

function workbookXml(sheets) {
  let xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  xml += '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">';
  xml += '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews>';
  xml += '<sheets>';
  for (let i = 0; i < sheets.length; i += 1) {
    xml += `<sheet name="${escapeXmlText(sheets[i].name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`;
  }
  xml += '</sheets>';
  xml += '</workbook>';
  return xml;
}

function workbookRelsXml(sheetCount) {
  let xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  xml += '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
  for (let i = 1; i <= sheetCount; i += 1) {
    xml += `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i}.xml"/>`;
  }
  xml += `<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
  xml += '</Relationships>';
  return xml;
}

// ---------------------------------------------------------------------------
// 单张工作表 XML（dimension / 冻结表头 / 列宽 / 单元格 / autoFilter）
// ---------------------------------------------------------------------------
function sheetXml(sheet, first) {
  const hasHeader = sheet.header.length > 0;
  let cols = sheet.header.length;
  for (const row of sheet.rows) {
    if (row.length > cols) cols = row.length;
  }
  if (cols === 0) cols = 1;
  let rowCount = sheet.rows.length + (hasHeader ? 1 : 0);
  if (rowCount === 0) rowCount = 1;

  let xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  xml += '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">';
  xml += `<dimension ref="A1:${columnName(cols)}${rowCount}"/>`;
  xml += '<sheetViews><sheetView';
  if (first) xml += ' tabSelected="1"';
  xml += ' workbookViewId="0">';
  if (hasHeader) {
    xml += '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>';
    xml += '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>';
  }
  xml += '</sheetView></sheetViews>';
  xml += `<sheetFormatPr defaultRowHeight="${DEFAULT_ROW_HEIGHT}"/>`;
  if (sheet.widths.length > 0) {
    xml += '<cols>';
    for (let j = 0; j < cols && j < sheet.widths.length; j += 1) {
      let width = sheet.widths[j];
      if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) continue;
      if (width > XLSX_LIMITS.maxColumnWidth) width = XLSX_LIMITS.maxColumnWidth;
      xml += `<col min="${j + 1}" max="${j + 1}" width="${width.toFixed(2)}" customWidth="1"/>`;
    }
    xml += '</cols>';
  }
  xml += '<sheetData>';
  let rowNumber = 1;
  if (hasHeader) {
    xml += rowXml(rowNumber, sheet.header, sheet.formats, true);
    rowNumber += 1;
  }
  for (const row of sheet.rows) {
    xml += rowXml(rowNumber, row, sheet.formats, false);
    rowNumber += 1;
  }
  xml += '</sheetData>';
  if (hasHeader && sheet.rows.length > 0) {
    xml += `<autoFilter ref="A1:${columnName(cols)}${rowNumber - 1}"/>`;
  }
  xml += '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>';
  xml += '</worksheet>';
  return xml;
}

function rowXml(rowNumber, cells, formats, header) {
  let xml = `<row r="${rowNumber}">`;
  for (let j = 0; j < cells.length; j += 1) {
    const format = j < formats.length ? formats[j] : '';
    xml += cellXml(cellRef(j + 1, rowNumber), cells[j], format, header);
  }
  xml += '</row>';
  return xml;
}

// 单元格判定顺序同 Go：表头样式 -> 公式 -> 日期 -> 布尔 -> 数字 -> 字符串。
// 数字类型入参一律写 <v> 数值（绝不写成字符串）。
function cellXml(ref, raw, format, header) {
  const style = header ? 1 : columnStyle(format);
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return '';
    return `<c r="${ref}" s="${style}"><v>${formatNumber(raw)}</v></c>`;
  }
  if (typeof raw === 'boolean') {
    return `<c r="${ref}" s="${style}" t="b"><v>${raw ? 1 : 0}</v></c>`;
  }
  const text = raw == null ? '' : String(raw);
  const trimmed = text.trim();
  if (trimmed.startsWith('=') && trimmed.length > 1) {
    return `<c r="${ref}" s="${style}"><f>${escapeXmlText(trimmed.slice(1))}</f></c>`;
  }
  if (!header) {
    const normalized = String(format == null ? '' : format).trim().toLowerCase();
    if (normalized === 'date') {
      const serial = dateSerial(trimmed);
      if (serial !== null) {
        return `<c r="${ref}" s="6"><v>${serial.toFixed(4)}</v></c>`;
      }
    }
    const bool = boolValue(trimmed);
    if (bool !== null) {
      return `<c r="${ref}" s="${style}" t="b"><v>${bool}</v></c>`;
    }
    if (normalized !== 'text' && normalized !== 'date') {
      const value = numberValue(trimmed, normalized);
      if (value !== null) {
        return `<c r="${ref}" s="${style}"><v>${formatNumber(value)}</v></c>`;
      }
    }
  }
  if (text === '') return '';
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXmlText(text)}</t></is></c>`;
}

function columnStyle(format) {
  switch (String(format == null ? '' : format).trim().toLowerCase()) {
    case 'number': return 3;
    case 'currency': return 4;
    case 'percent': return 5;
    case 'date': return 6;
    default: return 2;
  }
}

function boolValue(text) {
  switch (text.toLowerCase()) {
    case 'true': return 1;
    case 'false': return 0;
    default: return null;
  }
}

// 严格数字解析（只认十进制/小数/科学计数法，拒绝 '0x10'、'Infinity'、空串）。
const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseStrictFloat(text) {
  const trimmed = text.trim();
  if (trimmed === '' || !DECIMAL_NUMBER.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function numberValue(text, format) {
  if (text === '') return null;
  if (format === 'percent' && text.endsWith('%')) {
    const value = parseStrictFloat(text.slice(0, -1));
    return value === null ? null : value / 100;
  }
  return parseStrictFloat(text);
}

// Excel 1900 日期系统：UTC 毫秒 / 86400000 + 25569；只接受 Go 的 6 种 layout。
const DATE_TEXT = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/;

function dateSerial(text) {
  if (text === '') return null;
  const match = DATE_TEXT.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] === undefined ? 0 : Number(match[4]);
  const minute = match[5] === undefined ? 0 : Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const parsed = new Date(ms);
  if (
    parsed.getUTCFullYear() !== year
    || parsed.getUTCMonth() !== month - 1
    || parsed.getUTCDate() !== day
    || parsed.getUTCHours() !== hour
    || parsed.getUTCMinutes() !== minute
  ) {
    return null;
  }
  return ms / 86400000 + 25569;
}

// 等价 Go strconv.FormatFloat(v, 'f', -1, 64)：最短十进制、不使用指数。
function formatNumber(value) {
  if (!Number.isFinite(value)) return '0';
  const text = String(value);
  if (!/[eE]/.test(text)) return text;
  const match = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);
  if (!match) return text;
  const sign = match[1];
  const digits = match[2] + (match[3] || '');
  const point = match[2].length + Number(match[4]);
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

function cellRef(col, row) {
  return `${columnName(col)}${row}`;
}

export function columnName(col) {
  let value = col < 1 ? 1 : Math.floor(col);
  let name = '';
  while (value > 0) {
    value -= 1;
    name = String.fromCharCode(65 + (value % 26)) + name;
    value = Math.floor(value / 26);
  }
  return name;
}

// ---------------------------------------------------------------------------
// XML 转义（与 Go escapeXMLText 对齐：& < > " ' 五实体 + 丢弃 <0x20 控制符，保留 \t）
// ---------------------------------------------------------------------------
export function escapeXmlText(text) {
  const fn = ooxml && ooxml.escapeXMLText;
  if (typeof fn === 'function') return fn(text);
  let out = '';
  for (const char of String(text == null ? '' : text)) {
    switch (char) {
      case '&': out += '&amp;'; break;
      case '<': out += '&lt;'; break;
      case '>': out += '&gt;'; break;
      case '"': out += '&quot;'; break;
      case "'": out += '&apos;'; break;
      default: {
        const code = char.codePointAt(0);
        if (code < 0x20 && code !== 0x09) continue;
        out += char;
      }
    }
  }
  return out;
}

const countChars = (text) => Array.from(String(text == null ? '' : text)).length;

// ---------------------------------------------------------------------------
// 包级关系 / 核心属性：优先复用 ooxml.js 的导出，缺失时用等价内联实现降级路径（同文件头 TODO）
// ---------------------------------------------------------------------------
function officeRootRels(target) {
  const fn = ooxml && (ooxml.officeRootRelsXML || ooxml.officeRootRels);
  if (typeof fn === 'function') {
    const value = fn(target);
    if (typeof value === 'string' && value) return value;
  }
  return localOfficeRootRelsXml(target);
}

function coreProps(title) {
  const fn = ooxml && (ooxml.corePropsXML || ooxml.corePropertiesXML);
  if (typeof fn === 'function') {
    const value = fn(title);
    if (typeof value === 'string' && value) return value;
  }
  return localCorePropsXml(title);
}

function appProps() {
  const fn = ooxml && (ooxml.appPropsXML || ooxml.appPropertiesXML);
  if (typeof fn === 'function') {
    const value = fn('Tomorrow');
    if (typeof value === 'string' && value) return value;
  }
  return APP_XML;
}

function localOfficeRootRelsXml(target) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${escapeXmlText(target)}"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;
}

function localCorePropsXml(title) {
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${escapeXmlText(title)}</dc:title>
<dc:creator>Tomorrow</dc:creator>
<cp:lastModifiedBy>Tomorrow</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>
<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;
}

// ---------------------------------------------------------------------------
// ZIP 适配：把部件交给 zip.js（createZip/writeZip/default 任一导出）
// ---------------------------------------------------------------------------
function createZipBuffer(parts) {
  const fn = zip && (zip.createZip || zip.writeZip || zip.default);
  if (typeof fn !== 'function') {
    throw new Error('documents/zip.js 未导出 createZip(parts)');
  }
  const payload = parts.map((part) => {
    const content = typeof part.content === 'string' ? part.content : String(part.content);
    return { name: part.name, content, data: content };
  });
  const output = fn(payload);
  if (output && typeof output.then === 'function') {
    throw new Error('documents/zip.js 打包必须同步返回 Buffer（buildXlsx 为同步 API）');
  }
  if (Buffer.isBuffer(output)) return output;
  if (output instanceof Uint8Array) {
    return Buffer.from(output.buffer, output.byteOffset, output.byteLength);
  }
  if (typeof output === 'string') return Buffer.from(output, 'binary');
  throw new Error('documents/zip.js 打包未返回 Buffer');
}

// ---------------------------------------------------------------------------
// 固定部件（同 Go const）
// ---------------------------------------------------------------------------
const APP_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
<Application>Tomorrow</Application>
<DocSecurity>0</DocSecurity>
<ScaleCrop>false</ScaleCrop>
<SharedDoc>false</SharedDoc>
<HyperlinksChanged>false</HyperlinksChanged>
<AppVersion>16.0000</AppVersion>
</Properties>`;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="4">
<numFmt numFmtId="164" formatCode="&quot;¥&quot;#,##0.00"/>
<numFmt numFmtId="165" formatCode="0.00%"/>
<numFmt numFmtId="166" formatCode="#,##0.00"/>
<numFmt numFmtId="167" formatCode="yyyy-mm-dd"/>
</numFmts>
<fonts count="2">
<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="3">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFB0B7C3"/></left><right style="thin"><color rgb="FFB0B7C3"/></right><top style="thin"><color rgb="FFB0B7C3"/></top><bottom style="thin"><color rgb="FFB0B7C3"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="167" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
