// 方式：把 Markdown 清洗后按结构分派——pdf 交 documents/pdf.js 折行分页，pptx 交 documents/pptx.js
//       按标题分页，xlsx 由本层抽取 Markdown 表格后交 documents/xlsx.js 写表，docx 由本层用
//       documents/zip.js + documents/ooxml.js 组装 WordprocessingML；全程零第三方依赖。
// 类型：四种可下载文件 docx / xlsx / pptx / pdf，各带固定 MIME 与扩展名；不执行正文里的任何脚本或宏，
//       表格里形似外链公式的内容由 xlsx 模块的黑名单直接拒绝。
// 时间：每次调用即时渲染，不落盘、不缓存、不读历史；docProps 里只写生成时刻做标记。
// 权重：输入长度与结构上限优先（超限拒绝，不静默截断）；先清洗再渲染，渲染失败返回错误码，绝不产出半成品。
// 呈现：返回 { ok, buffer, filename, mime }；失败返回 { ok:false, code, message, status }，由路由层转成附件或错误信封。
import { PDF_MAX_PAGES, PDF_MIME_TYPE, renderPdf } from './pdf.js';
import { PPTX_MIME_TYPE, buildPptx } from './pptx.js';
import { XLSX_LIMITS, XLSX_MIME, buildXlsx } from './xlsx.js';
import { writeZip } from './zip.js';
import { appPropsXML, corePropsXML, escapeXMLText, officeRootRelsXML } from './ooxml.js';

export const DOCUMENT_FORMATS = Object.freeze(['docx', 'xlsx', 'pptx', 'pdf']);

const MAX_MARKDOWN_CODE_POINTS = 100000;
const MAX_TITLE_CODE_POINTS = 120;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export const DOCUMENT_LIMITS = Object.freeze({
  maxMarkdownCodePoints: MAX_MARKDOWN_CODE_POINTS,
  maxTitleCodePoints: MAX_TITLE_CODE_POINTS,
  maxOutputBytes: MAX_OUTPUT_BYTES,
  maxPdfPages: PDF_MAX_PAGES,
  maxXlsxSheets: XLSX_LIMITS.maxSheets,
  maxXlsxRows: XLSX_LIMITS.maxRows,
  maxXlsxCols: XLSX_LIMITS.maxCols,
  maxXlsxCells: XLSX_LIMITS.maxCells,
  maxXlsxCellCodePoints: XLSX_LIMITS.maxCellChars,
});

export const DOCUMENT_MIME = Object.freeze({
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: XLSX_MIME,
  pptx: PPTX_MIME_TYPE,
  pdf: PDF_MIME_TYPE,
});

// 渲染期可预期的拒绝（格式/长度/结构），由 renderDocument 统一转成 { ok:false }。
class DocumentError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'DocumentError';
    this.code = code;
    this.status = status;
  }
}
const reject = (code, message, status) => { throw new DocumentError(code, message, status); };

// ---------------------------------------------------------------------------
// 通用清洗：控制字符、非法 XML 码点、BOM、标题与文件名
// ---------------------------------------------------------------------------

const countCodePoints = (value) => Array.from(value).length;

// 去掉 XML 1.0 不允许出现的字符（C0 控制符、孤立代理项、U+FFFE/U+FFFF）。
// 保留 \t / \n / \r，换行归一化交给 normalizeMarkdown。
function sanitizeText(value) {
  let out = '';
  for (const ch of value) {
    const cp = ch.codePointAt(0);
    if (cp === 0x09 || cp === 0x0a || cp === 0x0d) { out += ch; continue; }
    if (cp < 0x20 || cp === 0x7f) continue;
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    if (cp === 0xfffe || cp === 0xffff) continue;
    out += ch;
  }
  return out;
}

function sanitizeTitle(value) {
  if (typeof value !== 'string') return '';
  const text = sanitizeText(value).replace(/[\t\n\r]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cps = Array.from(text);
  return cps.length > MAX_TITLE_CODE_POINTS
    ? cps.slice(0, MAX_TITLE_CODE_POINTS).join('').trim()
    : text;
}

// Go 版用 path.Base + 过滤控制符；Node 版直接剥掉路径分隔与文件系统保留字符，
// 这样 Content-Disposition 里不可能出现目录穿越、引号或换行注入。
function documentFilename(title, format) {
  let name = sanitizeTitle(title).replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim();
  name = name.replace(/^[. ]+/, '').replace(/[. ]+$/, '');
  if (!name) name = '文档';
  return name + '.' + format;
}

function normalizeMarkdown(markdown) {
  return sanitizeText(markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
}

// ---------------------------------------------------------------------------
// Markdown 基础解析（docx 分块与 xlsx 抽表共用）
// ---------------------------------------------------------------------------

function markdownHeadingText(line) {
  let level = 0;
  while (level < line.length && line[level] === '#') level += 1;
  if (level === 0 || level > 6 || level >= line.length || line[level] !== ' ') return null;
  const text = line.slice(level + 1).trim().replace(/#+$/, '').trim();
  return text ? { level, text } : null;
}

function tableSeparator(line) {
  const cells = splitTableRow(line);
  if (!cells.length) return false;
  for (const cell of cells) {
    if (cell === '') return false;
    let hasDash = false;
    for (const ch of cell) {
      if (ch === '-') hasDash = true;
      else if (ch !== ':') return false;
    }
    if (!hasDash) return false;
  }
  return true;
}

function splitTableRow(line) {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  if (!text.trim()) return [];
  return text.split('|').map((cell) => cell.trim());
}

// 与 xagent 一致：只去掉强调与行内代码标记，保留纯文本。
function stripInlineMarks(text) {
  return text.replace(/\*\*/g, '').replace(/__/g, '').replace(/~~/g, '').replace(/`/g, '').trim();
}

// ---------------------------------------------------------------------------
// DOCX（WordprocessingML：标题 + 段落 + 列表 + 表格；固定 OOXML，无宏无外链）
// ---------------------------------------------------------------------------

const DOCX_HEADING_HALF_POINTS = { 1: 40, 2: 32, 3: 28, 4: 26, 5: 24, 6: 22 };

function docxParagraph(text, { heading = 0, bold = false, indent = 0, mono = false } = {}) {
  const paragraphProperties = [];
  if (heading) {
    paragraphProperties.push('<w:spacing w:before="240" w:after="120"/>');
    paragraphProperties.push(`<w:outlineLvl w:val="${heading - 1}"/>`);
  } else if (indent) {
    paragraphProperties.push('<w:spacing w:before="0" w:after="100"/>');
    paragraphProperties.push(`<w:ind w:left="${indent}"/>`);
  } else {
    paragraphProperties.push('<w:spacing w:before="0" w:after="120"/>');
  }

  const runProperties = [];
  if (heading) {
    runProperties.push('<w:b/>');
    runProperties.push(`<w:sz w:val="${DOCX_HEADING_HALF_POINTS[heading]}"/>`);
    runProperties.push(`<w:szCs w:val="${DOCX_HEADING_HALF_POINTS[heading]}"/>`);
  } else if (mono) {
    runProperties.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>');
    runProperties.push('<w:sz w:val="18"/>');
  } else {
    if (bold) runProperties.push('<w:b/>');
    runProperties.push('<w:sz w:val="22"/>');
  }

  const run = `<w:r>${runProperties.length ? `<w:rPr>${runProperties.join('')}</w:rPr>` : ''}`
    + `<w:t xml:space="preserve">${escapeXMLText(text)}</w:t></w:r>`;
  return `<w:p><w:pPr>${paragraphProperties.join('')}</w:pPr>${run}</w:p>`;
}

function docxListText(line) {
  for (const prefix of ['- ', '* ', '+ ']) {
    if (line.startsWith(prefix)) return '• ' + stripInlineMarks(line.slice(prefix.length));
  }
  const ordered = /^(\d{1,4})[.)]\s+(.*)$/.exec(line);
  if (ordered) return `${ordered[1]}. ${stripInlineMarks(ordered[2])}`;
  return null;
}

// 与 Go 版 documentXML 的差别：按 Markdown 结构写标题/列表/表格，而不是逐行裸段落，
// 但仍是同一套固定 OOXML 标签，不引入样式表、宏或外部关系。
function docxBodyXML(markdown) {
  const lines = markdown.split('\n');
  const paragraphs = [];
  let inCode = false;
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.trim();
    if (line.startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      paragraphs.push(docxParagraph(raw.replace(/\t/g, '    ').replace(/\s+$/, '') || ' ', { mono: true }));
      continue;
    }
    if (!line) continue;
    const heading = markdownHeadingText(line);
    if (heading) {
      paragraphs.push(docxParagraph(stripInlineMarks(heading.text), { heading: heading.level }));
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && tableSeparator(lines[i + 1])) {
      paragraphs.push(docxParagraph(splitTableRow(line).join(' | '), { bold: true, indent: 240 }));
      let j = i + 2;
      while (j < lines.length && lines[j].includes('|') && lines[j].trim() !== '') {
        if (!tableSeparator(lines[j])) {
          paragraphs.push(docxParagraph(splitTableRow(lines[j]).join(' | '), { indent: 240 }));
        }
        j += 1;
      }
      i = j - 1;
      continue;
    }
    const list = docxListText(line);
    if (list) {
      paragraphs.push(docxParagraph(list, { indent: 240 }));
      continue;
    }
    paragraphs.push(docxParagraph(stripInlineMarks(line)));
  }
  return paragraphs.join('');
}

const DOCX_CONTENT_TYPES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
  + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
  + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
  + '</Types>';

function documentXML(body) {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    + body
    + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
    + '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>'
    + '</w:sectPr></w:body></w:document>';
}

function renderDOCX(markdown, title) {
  // 只有空代码围栏等极端输入时 body 会为空；补一个纯文本段落，避免产出无正文的 docx。
  const body = docxBodyXML(markdown)
    || docxParagraph(stripInlineMarks(markdown.replace(/```/g, ' ').replace(/\s+/g, ' ').trim()) || '文档');
  return writeZip([
    { name: '[Content_Types].xml', content: DOCX_CONTENT_TYPES_XML },
    { name: '_rels/.rels', content: officeRootRelsXML('word/document.xml') },
    { name: 'docProps/core.xml', content: corePropsXML(title) },
    { name: 'docProps/app.xml', content: appPropsXML('Tomorrow') },
    { name: 'word/document.xml', content: documentXML(body) },
  ]);
}

// ---------------------------------------------------------------------------
// XLSX 输入抽取：Markdown 表格 → 工作表；无表格时把非空行写成单列表
// （与 xagent xlsxSheetsFromMarkdown 对齐；实际 XML 打包交给 documents/xlsx.js）
// ---------------------------------------------------------------------------

function xlsxSheetsFromMarkdown(markdown) {
  const lines = markdown.split('\n');
  const sheets = [];
  let heading = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    const parsed = markdownHeadingText(line);
    if (parsed) {
      heading = parsed.text;
      continue;
    }
    if (!line.includes('|') || i + 1 >= lines.length || !tableSeparator(lines[i + 1])) continue;
    const header = splitTableRow(line);
    const rows = [];
    let j = i + 2;
    while (j < lines.length && lines[j].includes('|') && lines[j].trim() !== '') {
      if (!tableSeparator(lines[j])) rows.push(splitTableRow(lines[j]));
      j += 1;
    }
    sheets.push({ name: heading || `表格${sheets.length + 1}`, header, rows });
    heading = '';
    i = j - 1;
  }
  if (sheets.length) return sheets;

  const rows = [];
  for (const line of lines) {
    const text = line.trim();
    if (!text) continue;
    rows.push([text]);
  }
  return [{ name: 'Sheet1', header: [], rows }];
}

// ---------------------------------------------------------------------------
// 对外入口
// ---------------------------------------------------------------------------

function deriveTitle(markdown) {
  for (const raw of markdown.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const heading = markdownHeadingText(line);
    if (heading) return heading.text;
    return Array.from(stripInlineMarks(line)).slice(0, 40).join('');
  }
  return '';
}

// 兄弟模块抛的是带中文文案的 Error（另有 PDF_EMPTY/PDF_TOO_MANY_PAGES 代码）。
// 中文校验错误按「输入不可渲染」返回 422 并把原因带出去；其余视为内部错误 500，不泄露堆栈。
function mapBuildError(error) {
  if (error instanceof DocumentError) return error;
  if (error && error.code === 'PDF_EMPTY') {
    return new DocumentError('documents.empty_content', '没有可渲染的内容', 422);
  }
  if (error && error.code === 'PDF_TOO_MANY_PAGES') {
    return new DocumentError('documents.render_failed', error.message, 422);
  }
  if (error instanceof Error && typeof error.message === 'string' && /[\u4e00-\u9fa5]/.test(error.message)) {
    return new DocumentError('documents.render_failed', error.message, 422);
  }
  return new DocumentError('documents.render_failed', '文档生成失败', 500);
}

function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    reject('documents.invalid_input', '请求体必须是 JSON 对象', 400);
  }
  const format = typeof input.format === 'string' ? input.format.trim().toLowerCase() : '';
  if (!DOCUMENT_FORMATS.includes(format)) {
    reject('documents.invalid_format', '仅支持 docx、xlsx、pptx、pdf', 400);
  }
  if (typeof input.markdown !== 'string') {
    reject('documents.invalid_input', 'markdown 必须是字符串', 400);
  }
  if (input.title != null && typeof input.title !== 'string') {
    reject('documents.invalid_input', 'title 必须是字符串', 400);
  }
  if (countCodePoints(input.markdown) > MAX_MARKDOWN_CODE_POINTS) {
    reject('documents.content_too_large', `正文最多 ${MAX_MARKDOWN_CODE_POINTS} 字符`, 413);
  }
  return { format, title: input.title ?? '', markdown: input.markdown };
}

function buildDocument(format, markdown, title) {
  switch (format) {
    case 'docx': return renderDOCX(markdown, title);
    case 'xlsx': return buildXlsx({ title, sheets: xlsxSheetsFromMarkdown(markdown) });
    case 'pptx': return buildPptx({ title, markdown });
    case 'pdf': return renderPdf(markdown);
    default: return reject('documents.invalid_format', '仅支持 docx、xlsx、pptx、pdf', 400);
  }
}

export async function renderDocument(input) {
  try {
    const { format, title, markdown } = validateInput(input);
    const cleanMarkdown = normalizeMarkdown(markdown);
    if (!cleanMarkdown.trim()) reject('documents.empty_content', '正文不能为空', 422);

    const documentTitle = sanitizeTitle(title) || sanitizeTitle(deriveTitle(cleanMarkdown)) || '文档';
    const filename = documentFilename(documentTitle, format);

    let buffer;
    try {
      buffer = buildDocument(format, cleanMarkdown, documentTitle);
    } catch (error) {
      throw mapBuildError(error);
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      reject('documents.render_failed', '文档生成失败', 500);
    }
    if (buffer.length > MAX_OUTPUT_BYTES) {
      reject('documents.output_too_large', '生成文件过大', 413);
    }
    return { ok: true, buffer, filename, mime: DOCUMENT_MIME[format] };
  } catch (error) {
    if (error instanceof DocumentError) {
      return { ok: false, code: error.code, message: error.message, status: error.status };
    }
    return { ok: false, code: 'documents.render_failed', message: '文档生成失败', status: 500 };
  }
}
