// 文档生成 · PDF（移植自 xagent Go 模块 documents/pdf.go，零第三方依赖，只用内置 Buffer）
//
// 五问：
// 方式：段落/Markdown → 文本折行（宽字符按 1.0×size，西文按 0.5×size）→ 纵向分页 → 内容流逐行
//       绝对定位；文本一律写成 UTF-16BE 十六进制串，中文走 Adobe 标准 CID 字体 STSong-Light +
//       UniGB-UCS2-H + ToUnicode CMap（不嵌入字体文件）；再手写对象表、xref、trailer。
// 类型：buildPdf 入参 { title?, paragraphs: Array<{text,heading?,size?,level?}> } → Buffer；
//       renderPdf 入参 Markdown 字符串 → Buffer；MIME 固定 application/pdf。
// 时间：纯函数，无 IO、无随机、无时钟；同一输入字节级确定（ToUnicode 码位升序、对象编号固定）。
// 权重：标题 24 > 小节标题（默认 20，按 level 取 24/20/17/15/13/12）> 正文 11 > 代码 9；
//       没有任何可渲染文字抛 PDF_EMPTY，超过 200 页抛 PDF_TOO_MANY_PAGES。
// 呈现：A4 595.28×841.89、页边距 56.7、单栏单字体 /F1；中文可见性依赖阅读器内置/替换
//       STSong-Light（未嵌入字体，无 CJK 字体时显示替代字形）；限制见文件末尾注释。

export const PDF_MIME_TYPE = 'application/pdf';
// 与兄弟模块（xlsx.js 的 XLSX_MIME）保持一致的短名，便于 service 层统一接入。
export const PDF_MIME = PDF_MIME_TYPE;
export const PDF_EXTENSION = 'pdf';
export const PDF_MAX_PAGES = 200;
export const PDF_PAGE_WIDTH = 595.28;
export const PDF_PAGE_HEIGHT = 841.89;
export const PDF_MARGIN = 56.7;
export const PDF_TITLE_SIZE = 24;
export const PDF_BODY_SIZE = 11;
export const PDF_CODE_SIZE = 9;

const HEADING_SIZES = { 1: 24, 2: 20, 3: 17, 4: 15, 5: 13, 6: 12 };
const DEFAULT_HEADING_LEVEL = 2;

// ---------------------------------------------------------------------------
// 文本度量（与 Go 版 pdfRuneWidth / pdfWideRune / pdfTokens / pdfWrap 对齐）
// ---------------------------------------------------------------------------

// pdfWideRune：CJK/全角/emoji 等按一个字号宽度排版的码位区间。
export function pdfWideRune(codePoint) {
  return codePoint >= 0x1100 && (codePoint <= 0x115f || codePoint === 0x2329 || codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) || (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) || (codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) || (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) || (codePoint >= 0x20000 && codePoint <= 0x3fffd));
}

function pdfRuneWidth(codePoint, size, mono) {
  if (codePoint === 0x09) return 2 * size;
  if (codePoint < 0x20) return 0;
  if (pdfWideRune(codePoint)) return size;
  if (mono) return 0.6 * size;
  return 0.5 * size;
}

export function pdfTextWidth(text, size, mono = false) {
  let width = 0;
  for (const character of text) width += pdfRuneWidth(character.codePointAt(0), size, mono);
  return width;
}

// pdfTokens：空格独立成 token，宽字符逐字成 token，控制字符丢弃，其余按词聚合。
export function pdfTokens(text) {
  const tokens = [];
  let word = '';
  const flush = () => {
    if (word.length > 0) {
      tokens.push(word);
      word = '';
    }
  };
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    if (codePoint === 0x20) {
      flush();
      tokens.push(' ');
    } else if (codePoint < 0x20) {
      continue;
    } else if (pdfWideRune(codePoint)) {
      flush();
      tokens.push(character);
    } else {
      word += character;
    }
  }
  flush();
  return tokens;
}

function trimRightSpaces(text) {
  return text.replace(/ +$/u, '');
}

// pdfWrap：按版心宽度折行；超长单词退化为逐字符折行。
export function pdfWrap(text, size, mono = false) {
  const maxWidth = PDF_PAGE_WIDTH - 2 * PDF_MARGIN;
  const tokens = pdfTokens(text);
  const lines = [];
  let current = '';
  let width = 0;
  const push = () => {
    lines.push(trimRightSpaces(current));
    current = '';
    width = 0;
  };
  for (const token of tokens) {
    if (token === ' ') {
      if (width > 0) {
        current += ' ';
        width += pdfRuneWidth(0x20, size, mono);
      }
      continue;
    }
    const tokenWidth = pdfTextWidth(token, size, mono);
    if (tokenWidth > maxWidth) {
      for (const character of token) {
        const characterWidth = pdfRuneWidth(character.codePointAt(0), size, mono);
        if (width > 0 && width + characterWidth > maxWidth) push();
        current += character;
        width += characterWidth;
      }
      continue;
    }
    if (width > 0 && width + tokenWidth > maxWidth) push();
    current += token;
    width += tokenWidth;
  }
  if (current.trim() !== '' || lines.length === 0) lines.push(trimRightSpaces(current));
  return lines;
}

function pdfASCIIOnly(text) {
  for (const character of text) {
    if (character.codePointAt(0) >= 0x80) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Markdown 行解析（与 Go 版 pdfMarkdownLines 及其依赖的 xlsx 辅助函数对齐）
// ---------------------------------------------------------------------------

function pdfHeadingLevel(line) {
  let level = 0;
  while (level < line.length && line[level] === '#') level += 1;
  if (level === 0 || level > 6 || level >= line.length || line[level] !== ' ') return 0;
  return level;
}

export function markdownHeadingText(line) {
  let level = 0;
  while (level < line.length && line[level] === '#') level += 1;
  if (level === 0 || level > 6 || level >= line.length || line[level] !== ' ') return '';
  let text = line.slice(level + 1).trim();
  text = text.replace(/#+$/u, '');
  return text.trim();
}

function pdfHeadingSize(level) {
  return HEADING_SIZES[level] || 12;
}

function pdfListText(line) {
  for (const prefix of ['- ', '* ', '+ ']) {
    if (line.startsWith(prefix)) return '- ' + line.slice(prefix.length).trim();
  }
  let index = 0;
  while (index < line.length && line[index] >= '0' && line[index] <= '9') index += 1;
  if (index > 0 && index + 1 < line.length && (line[index] === '.' || line[index] === ')') && line[index + 1] === ' ') {
    return line.slice(0, index + 1) + ' ' + line.slice(index + 2).trim();
  }
  return '';
}

// pdfStripInline：去掉 Markdown 强调与行内代码标记，保留纯文本。
export function pdfStripInline(text) {
  return text.split('**').join('').split('__').join('').split('~~').join('').split('`').join('').trim();
}

function xlsxSplitRow(line) {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  if (text.trim() === '') return [];
  return text.split('|').map(part => part.trim());
}

function xlsxTableSeparator(line) {
  const cells = xlsxSplitRow(line);
  if (cells.length === 0) return false;
  for (const cell of cells) {
    if (cell === '') return false;
    let hasDash = false;
    for (const character of cell) {
      if (character === '-') hasDash = true;
      else if (character === ':') continue;
      else return false;
    }
    if (!hasDash) return false;
  }
  return true;
}

function pdfTableSeparatorLine(columns) {
  const count = columns < 1 ? 1 : columns;
  return new Array(count).fill('------').join(' | ');
}

function normalizeNewlines(text) {
  return text.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n');
}

// 逐行解析 Markdown 为排版行；行对象带 size / mono / gap（段前垂直间距）。
export function pdfMarkdownLines(markdown) {
  const source = normalizeNewlines(String(markdown)).split('\n');
  const out = [];
  let pending = 0;
  let inCode = false;
  const emit = (value, size, mono, gap) => {
    const wrapped = pdfWrap(value, size, mono);
    for (let index = 0; index < wrapped.length; index += 1) {
      out.push({ text: wrapped[index], size, mono: mono && pdfASCIIOnly(wrapped[index]), gap: index === 0 ? gap : 0 });
    }
  };
  for (let index = 0; index < source.length; index += 1) {
    const raw = source[index];
    const trimmed = raw.trim();
    if (trimmed.startsWith('```')) {
      inCode = !inCode;
      if (pending < 6) pending = 6;
      continue;
    }
    if (inCode) {
      let code = raw.replace(/[ \t]+$/u, '').split('\t').join('    ');
      if (code === '') code = ' ';
      const wrapped = pdfWrap(code, PDF_CODE_SIZE, true);
      for (let row = 0; row < wrapped.length; row += 1) {
        out.push({
          text: wrapped[row], size: PDF_CODE_SIZE, mono: pdfASCIIOnly(wrapped[row]),
          gap: row === 0 ? pending : 0,
        });
      }
      pending = 0;
      continue;
    }
    if (trimmed === '') {
      if (pending < 6) pending = 6;
      continue;
    }
    const headingLevel = pdfHeadingLevel(trimmed);
    if (headingLevel > 0) {
      const heading = markdownHeadingText(trimmed);
      const size = pdfHeadingSize(headingLevel);
      let gap = pending;
      if (gap < 12) gap = 12;
      emit(pdfStripInline(heading), size, false, gap);
      pending = 6;
      continue;
    }
    if (trimmed.includes('|') && index + 1 < source.length && xlsxTableSeparator(source[index + 1])) {
      const header = xlsxSplitRow(trimmed);
      const rows = [];
      let cursor = index + 2;
      while (cursor < source.length && source[cursor].includes('|') && source[cursor].trim() !== '') {
        if (xlsxTableSeparator(source[cursor])) {
          cursor += 1;
          continue;
        }
        rows.push(xlsxSplitRow(source[cursor]));
        cursor += 1;
      }
      let columns = header.length;
      for (const row of rows) {
        if (row.length > columns) columns = row.length;
      }
      let gap = pending;
      if (gap < 6) gap = 6;
      emit(header.join(' | '), 10.5, false, gap);
      emit(pdfTableSeparatorLine(columns), 10.5, false, 0);
      for (const row of rows) emit(row.join(' | '), 10.5, false, 0);
      index = cursor - 1;
      pending = 6;
      continue;
    }
    const bullet = pdfListText(trimmed);
    if (bullet !== '') {
      let gap = pending;
      if (gap < 3) gap = 3;
      emit('  ' + bullet, PDF_BODY_SIZE, false, gap);
      pending = 1;
      continue;
    }
    emit(pdfStripInline(trimmed), PDF_BODY_SIZE, false, pending);
    pending = 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 段落文档（buildPdf 的输入）→ 排版行
// ---------------------------------------------------------------------------

function normalizeText(value) {
  if (typeof value === 'string') return normalizeNewlines(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return '';
}

function paragraphOf(entry) {
  if (typeof entry === 'string') return { text: entry };
  if (entry && typeof entry === 'object') return entry;
  if (typeof entry === 'number' && Number.isFinite(entry)) return { text: String(entry) };
  return { text: '' };
}

function paragraphSize(paragraph, heading) {
  const size = Number(paragraph.size);
  if (Number.isFinite(size) && size > 0) return size;
  if (!heading) return PDF_BODY_SIZE;
  const level = Math.trunc(Number(paragraph.level));
  return HEADING_SIZES[level >= 1 && level <= 6 ? level : DEFAULT_HEADING_LEVEL];
}

function documentLines({ title, paragraphs }) {
  const out = [];
  let pending = 0;
  const emit = (value, size, mono, gap) => {
    const wrapped = pdfWrap(value, size, mono);
    for (let index = 0; index < wrapped.length; index += 1) {
      out.push({ text: wrapped[index], size, mono: mono && pdfASCIIOnly(wrapped[index]), gap: index === 0 ? gap : 0 });
    }
  };
  const titleText = normalizeText(title).trim();
  if (titleText !== '') {
    emit(pdfStripInline(titleText.replace(/\s+/gu, ' ')), PDF_TITLE_SIZE, false, 0);
    pending = 12;
  }
  const entries = Array.isArray(paragraphs) ? paragraphs : [];
  for (const entry of entries) {
    const paragraph = paragraphOf(entry);
    const heading = paragraph.heading === true;
    const size = paragraphSize(paragraph, heading);
    const sourceLines = normalizeText(paragraph.text).split('\n');
    let local = 0;
    for (const rawLine of sourceLines) {
      const trimmed = rawLine.trim();
      if (trimmed === '') {
        if (pending < 6) pending = 6;
        continue;
      }
      if (heading) {
        emit(pdfStripInline(trimmed), size, false, local === 0 ? Math.max(pending, 12) : 6);
        pending = 6;
        local += 1;
        continue;
      }
      const bullet = pdfListText(trimmed);
      if (bullet !== '') {
        emit('  ' + bullet, size, false, Math.max(pending, 3));
        pending = 1;
        local += 1;
        continue;
      }
      emit(pdfStripInline(trimmed), size, false, pending);
      pending = 1;
      local += 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 分页（页对象只保留已定位的行；y 为基线坐标）
// ---------------------------------------------------------------------------

function pdfError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function pdfPaginate(lines) {
  const pages = [];
  let current = [];
  let cursor = PDF_PAGE_HEIGHT - PDF_MARGIN;
  const newPage = () => {
    if (current.length > 0) {
      pages.push(current);
      current = [];
      if (pages.length > PDF_MAX_PAGES) {
        throw pdfError('PDF_TOO_MANY_PAGES', `PDF 最多 ${PDF_MAX_PAGES} 页`);
      }
    }
    cursor = PDF_PAGE_HEIGHT - PDF_MARGIN;
  };
  for (const line of lines) {
    const lineHeight = line.size * 1.45;
    let gap = line.gap;
    if (cursor - gap - lineHeight < PDF_MARGIN) {
      newPage();
      gap = 0;
    }
    cursor -= gap;
    if (cursor - line.size < PDF_MARGIN) newPage();
    current.push({ text: line.text, size: line.size, y: cursor - line.size });
    cursor -= lineHeight;
  }
  if (current.length > 0) pages.push(current);
  if (pages.length > PDF_MAX_PAGES) throw pdfError('PDF_TOO_MANY_PAGES', `PDF 最多 ${PDF_MAX_PAGES} 页`);
  if (pages.length === 0) throw pdfError('PDF_EMPTY', '没有可渲染的内容');
  return pages;
}

// ---------------------------------------------------------------------------
// PDF 1.4 序列化
// ---------------------------------------------------------------------------

function pdfNumber(value) {
  return Number(value).toFixed(2);
}

// 把文本写成 UTF-16BE 十六进制串（含 FEFF BOM），同时登记用到的码元供 ToUnicode 使用。
function pdfHexString(text, used) {
  const parts = ['<FEFF'];
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    if (codePoint <= 0xffff) {
      parts.push(unitHex(codePoint));
      used.add(codePoint);
    } else {
      const offset = codePoint - 0x10000;
      const high = 0xd800 + (offset >> 10);
      const low = 0xdc00 + (offset & 0x3ff);
      parts.push(unitHex(high), unitHex(low));
      used.add(high);
      used.add(low);
    }
  }
  parts.push('>');
  return parts.join('');
}

function unitHex(unit) {
  return unit.toString(16).toUpperCase().padStart(4, '0');
}

function pdfToUnicodeCMap(used) {
  const codes = Array.from(used).sort((left, right) => left - right);
  const parts = [
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n',
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n',
    '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n',
  ];
  for (let start = 0; start < codes.length; start += 100) {
    const end = Math.min(start + 100, codes.length);
    parts.push(`${end - start} beginbfchar\n`);
    for (let index = start; index < end; index += 1) {
      const code = unitHex(codes[index]);
      parts.push(`<${code}> <${code}>\n`);
    }
    parts.push('endbfchar\n');
  }
  parts.push('endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n');
  return parts.join('');
}

function pdfStream(content) {
  const body = content.endsWith('\n') ? content : content + '\n';
  return `<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}endstream`;
}

function pdfPageStream(page, used) {
  const parts = ['q\nBT\n'];
  for (const line of page) {
    if (line.text === '') continue;
    parts.push(`/F1 ${pdfNumber(line.size)} Tf\n`);
    parts.push(`1 0 0 1 ${pdfNumber(PDF_MARGIN)} ${pdfNumber(line.y)} Tm\n`);
    parts.push(pdfHexString(line.text, used));
    parts.push(' Tj\n');
  }
  parts.push('ET\nQ\n');
  return parts.join('');
}

function serializePdf(pages) {
  const used = new Set();
  const streams = pages.map(page => pdfPageStream(page, used));
  const pageObject = index => 7 + 2 * index;
  const contentObject = index => 8 + 2 * index;
  const totalObjects = 6 + 2 * pages.length;

  const chunks = [];
  let offset = 0;
  const push = value => {
    const buffer = typeof value === 'string' ? Buffer.from(value, 'latin1') : value;
    chunks.push(buffer);
    offset += buffer.length;
  };
  const offsets = new Array(totalObjects + 1).fill(0);
  const writeObject = (number, body) => {
    offsets[number] = offset;
    push(`${number} 0 obj\n${body}\nendobj\n`);
  };

  push('%PDF-1.4\n');
  push(Buffer.from([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const kids = pages.map((page, index) => `${pageObject(index)} 0 R`);
  writeObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
  writeObject(2, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`);
  writeObject(3, '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [4 0 R] /ToUnicode 6 0 R >>');
  writeObject(4, '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor 5 0 R /DW 1000 >>');
  writeObject(5, '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 80 >>');
  writeObject(6, pdfStream(pdfToUnicodeCMap(used)));
  for (let index = 0; index < pages.length; index += 1) {
    writeObject(pageObject(index),
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfNumber(PDF_PAGE_WIDTH)} ${pdfNumber(PDF_PAGE_HEIGHT)}] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObject(index)} 0 R >>`);
    writeObject(contentObject(index), pdfStream(streams[index]));
  }

  const xref = offset;
  push(`xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`);
  for (let number = 1; number <= totalObjects; number += 1) {
    push(`${String(offsets[number]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// 对外入口
// ---------------------------------------------------------------------------

/**
 * 由结构化段落生成 PDF 1.4 Buffer。
 * @param {{ title?: string, paragraphs?: Array<{ text?: string, heading?: boolean, size?: number, level?: number }|string> }} input
 * @returns {Buffer}
 */
export function buildPdf(input = {}) {
  const { title, paragraphs } = input || {};
  return serializePdf(pdfPaginate(documentLines({ title, paragraphs })));
}

/**
 * 由 Markdown 生成 PDF 1.4 Buffer（对应 Go 版 renderPDF(markdown)）。
 * @param {string} markdown
 * @returns {Buffer}
 */
export function renderPdf(markdown) {
  const text = typeof markdown === 'string'
    ? markdown
    : (markdown && typeof markdown.markdown === 'string' ? markdown.markdown : '');
  return serializePdf(pdfPaginate(pdfMarkdownLines(text)));
}

// Go 命名（renderPDF）别名，便于按参考实现直译的调用方接入。
export const renderPDF = renderPdf;

// ---------------------------------------------------------------------------
// 已知限制（与 xagent 参考实现一致，属预期行为而非缺陷）：
// 1. 字体不嵌入：STSong-Light 是 Adobe 标准 CID 字体（GB1），中文能否显示取决于阅读器是否
//    内置或能替换该字体。现代桌面阅读器（Acrobat/Chrome/Edge）通常可显示；最小化阅读器
//    （部分移动端、纯 latin 字体环境）可能显示替代字形或空白。
// 2. 西文宽度按 0.5×size 估算版心，但 Type0 字体未提供 /W 宽度表（默认 /DW 1000），
//    因此西文逐字按全角宽度渲染时，整行视觉宽度可能大于版心；中文本来按 1.0×size 估算，
//    不受影响。要完全消除偏差需嵌入 TTF 子集，本模块（零依赖）不做。
// 3. 无图片、无颜色、无表格线、无页眉页脚、无加密、无压缩（内容流未 deflate），与 Go 版一致；
//    文档元数据（/Info）也不生成。
// 4. 与 Go 版一致：折行会把行首空格当作可丢弃的分隔符，因此列表缩进与代码块行首缩进不会保留
//    （代码块内的 tab 先转 4 空格，仍会在折行时被丢弃）；行内连续空格折叠为单个空格。
// ---------------------------------------------------------------------------
