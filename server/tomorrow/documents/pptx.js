// pptx.js —— PPTX（Office Open XML 演示文稿）生成器，移植自 xagent
// backend/internal/modules/documents/pptx.go（728 行）+ ooxml.go 的 Office 包骨架。
//
// 五问（新文件自述）：
// 1. 方式：零第三方依赖，用字符串拼装 OOXML part，再交同批 ./zip.js 的 writeZip 打成 ZIP；
//    结构化 slides 优先，Markdown 作为回退（标题切页、代码块/表格分隔行跳过、超长要点拆续页）；
//    所有文本统一走 ./ooxml.js 的 escapeXMLText，避免 XML 注入与非法字符破坏包结构。
// 2. 类型：输入 { title, slides:[{ title, bullets?, text?, notes?, table?, image? }] }（或 markdown），
//    输出 Buffer（可直接写文件/入库/HTTP 下发），MIME 为 PPTX_MIME_TYPE。
//    生成的是 presentation 包，不含业务状态，纯函数、无 I/O、无全局可变状态。
// 3. 时间：documents 域收到「生成 PPTX」请求时同步构建；不读写 .data/store.json，
//    不改动任何 ds-*.test.mjs 断言的数据，不依赖系统时间以外的外部状态（core.xml 只取当前 UTC 时间戳）。
// 4. 权重：硬上限沿用 xagent 常量——最多 60 页、每页最多 12 条要点（文本段落同限）、
//    表格最多 8 列 20 行、单段文本最多 3000 字符、单图 5MiB、整份 20MiB；
//    越界或空内容抛 Error（信息带页码，便于上层转成 400）。图片/表格/备注是可选增强，
//    不传则不生成对应 part，最简场景只产出题述的最小可打开包。
// 5. 呈现：最小可打开 PPTX：package rels / docProps(core+app) / presentation + rels /
//    slideMaster / slideLayout / theme / 每页 slideN.xml + slideN.xml.rels；
//    有备注时追加 notesMaster 与 notesSlideN；图片写入 ppt/media 并在 slide rels 建 image 关系；
//    16:9（12192000×6858000 EMU），标题 32pt 加粗、正文 18pt、表格 12pt。
//
// 依赖约定（同批文件，本文件不修改它们）：
//   ./zip.js   -> writeZip(parts: {name, content:string|Buffer}[]) -> Buffer
//   ./ooxml.js -> officeRootRelsXML(target), corePropsXML(title), escapeXMLText(text),
//                 appPropsXML(application, { PresentationFormat, Slides })（PPTX 专有扩展属性）
import { writeZip } from './zip.js';
import { officeRootRelsXML, corePropsXML, appPropsXML, escapeXMLText } from './ooxml.js';

export const PPTX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const PPTX_MAX_SLIDES = 60;
const PPTX_MAX_BULLETS = 12;
const PPTX_MAX_TABLE_COLS = 8;
const PPTX_MAX_TABLE_ROWS = 20;
const PPTX_MAX_TEXT_RUNES = 3000;
const PPTX_MAX_IMAGE_BYTES = 5 << 20;
const PPTX_MAX_IMAGES_BYTES = 20 << 20;

const PPTX_SLIDE_WIDTH = 12192000;
const PPTX_SLIDE_HEIGHT = 6858000;
const PPTX_MARGIN_X = 609600;
const PPTX_TITLE_Y = 457200;
const PPTX_TITLE_H = 1143000;
const PPTX_BODY_GAP = 182880;
const PPTX_BODY_BOTTOM = 6553200;
const PPTX_SECTION_GAP = 91440;

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const NS_TABLE = 'http://schemas.openxmlformats.org/drawingml/2006/table';

const REL_TYPE = Object.freeze({
  officeDocument: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  core: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
  extended: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties',
  slideMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
  slideLayout: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
  slide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
  notesMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster',
  notesSlide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
  theme: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
  presProps: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps',
  viewProps: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps',
  tableStyles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles',
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
});

const CT = Object.freeze({
  rels: 'application/vnd.openxmlformats-package.relationships+xml',
  xml: 'application/xml',
  png: 'image/png',
  jpeg: 'image/jpeg',
  presentation: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
  slide: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
  slideMaster: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml',
  slideLayout: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml',
  notesMaster: 'application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml',
  notesSlide: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
  presProps: 'application/vnd.openxmlformats-officedocument.presentationml.presProps+xml',
  viewProps: 'application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml',
  tableStyles: 'application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml',
  core: 'application/vnd.openxmlformats-package.core-properties+xml',
  extended: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
});

const TABLE_STYLE_ID = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}';

const x = (value) => escapeXMLText(String(value == null ? '' : value));
const runeLength = (value) => [...String(value == null ? '' : value)].length;
const integerDiv = (a, b) => Math.trunc(a / b);

// ---------------------------------------------------------------------------
// 对外入口
// ---------------------------------------------------------------------------

/**
 * 构建 PPTX。
 * @param {{
 *   title?: string,
 *   slides?: Array<{title?: string, bullets?: string[], text?: string, notes?: string,
 *                   table?: {header?: string[], rows?: string[][]},
 *                   image?: {dataURI?: string, dataUri?: string, alt?: string}}>,
 *   markdown?: string,
 * }} options
 * @returns {Buffer}
 */
export function buildPptx(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const docTitle = typeof opts.title === 'string' && opts.title.trim() !== '' ? opts.title.trim() : '演示文稿';

  let slides;
  if (Array.isArray(opts.slides) && opts.slides.length > 0) {
    slides = normalizeStructuredSlides(opts.slides);
  } else if (typeof opts.markdown === 'string' && opts.markdown.trim() !== '') {
    slides = splitLongSlides(slidesFromMarkdown(opts.markdown));
  } else {
    throw new Error('没有可生成的幻灯片');
  }
  validateSlides(slides);

  return toBuffer(writeSlidePackage(slides, docTitle));
}

/**
 * Markdown 回退入口：与 buildPptx({ title, markdown }) 等价。
 * @param {string} markdown
 * @param {{title?: string}} [options]
 * @returns {Buffer}
 */
export function buildPptxFromMarkdown(markdown, options = {}) {
  const title = options && typeof options.title === 'string' ? options.title : undefined;
  return buildPptx({ title, markdown });
}

function toBuffer(result) {
  if (Buffer.isBuffer(result)) return result;
  if (result instanceof Uint8Array) {
    return Buffer.from(result.buffer, result.byteOffset, result.byteLength);
  }
  return Buffer.from(result);
}

// ---------------------------------------------------------------------------
// 输入归一化（结构化 slides）
// ---------------------------------------------------------------------------

function newSlide() {
  return { title: '', bullets: [], paragraphs: [], notes: '', table: null, image: null };
}

function normalizeStructuredSlides(rawSlides) {
  const out = [];
  let totalImageBytes = 0;
  for (let index = 0; index < rawSlides.length; index++) {
    const raw = rawSlides[index];
    const source = raw && typeof raw === 'object' ? raw : {};
    const slide = newSlide();
    slide.title = typeof source.title === 'string' ? source.title : '';
    if (Array.isArray(source.bullets)) {
      slide.bullets = source.bullets.map((item) => (typeof item === 'string' ? item : String(item == null ? '' : item)));
    }
    slide.paragraphs = textLines(source.text);
    slide.notes = typeof source.notes === 'string' ? source.notes : '';

    if (source.table && typeof source.table === 'object') {
      slide.table = {
        header: Array.isArray(source.table.header)
          ? source.table.header.map((cell) => (typeof cell === 'string' ? cell : String(cell == null ? '' : cell)))
          : [],
        rows: Array.isArray(source.table.rows)
          ? source.table.rows.map((row) =>
            Array.isArray(row)
              ? row.map((cell) => (typeof cell === 'string' ? cell : String(cell == null ? '' : cell)))
              : [])
          : [],
      };
    }

    if (source.image && typeof source.image === 'object') {
      const dataURI = typeof source.image.dataURI === 'string'
        ? source.image.dataURI
        : (typeof source.image.dataUri === 'string' ? source.image.dataUri : '');
      let decoded;
      try {
        decoded = decodeImageDataURI(dataURI);
      } catch (err) {
        throw new Error(`第 ${index + 1} 页图片：${err && err.message ? err.message : '数据不合法'}`);
      }
      if (decoded.data.length > PPTX_MAX_IMAGE_BYTES) {
        throw new Error(`第 ${index + 1} 页图片超过 5 MiB`);
      }
      totalImageBytes += decoded.data.length;
      if (totalImageBytes > PPTX_MAX_IMAGES_BYTES) {
        throw new Error('图片总大小超过 20 MiB');
      }
      const [width, height] = imageSize(decoded.data);
      slide.image = {
        data: decoded.data,
        ext: decoded.ext,
        alt: typeof source.image.alt === 'string' ? source.image.alt : '',
        width,
        height,
        mediaName: '',
      };
    }
    out.push(slide);
  }
  return out;
}

// text 字段按行拆成普通段落（不加项目符号），与 bullets 区分。
function textLines(text) {
  if (typeof text !== 'string' || text.trim() === '') return [];
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

// ---------------------------------------------------------------------------
// Markdown 回退（移植 pptxSlidesFromMarkdown）
// ---------------------------------------------------------------------------

function slidesFromMarkdown(markdown) {
  const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
  const slides = [];
  let current = null;
  let inCode = false;
  const flush = () => {
    if (current) {
      slides.push(current);
      current = null;
    }
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      if (line === '') continue;
      if (!current) current = newSlide();
      current.bullets.push(line);
      continue;
    }
    const heading = headingText(line);
    if (heading !== null) {
      flush();
      current = newSlide();
      current.title = stripInlineMarkdown(heading);
      continue;
    }
    if (line === '') continue;
    // Markdown 表格：带 | 的行 + 下一行是分隔行 → 收成 slide.table（不是逐行 bullet）
    if (line.includes('|')) {
      const idx = lines.indexOf(raw);
      const next = idx >= 0 && idx + 1 < lines.length ? lines[idx + 1].trim() : '';
      if (tableSeparator(line) || (next && tableSeparator(next))) {
        if (!current) current = newSlide();
        if (!current.table) {
          current.table = { header: splitTableRow(line) || [], rows: [] };
          continue;
        }
      } else if (current && current.table) {
        const row = splitTableRow(line);
        if (row && row.some((c) => c !== '')) current.table.rows.push(row);
        continue;
      }
    }
    if (tableSeparator(line)) continue;
    if (!current) current = newSlide();
    if (current.table && current.table.rows.length === 0 && line.includes('|')) continue;
    current.bullets.push(bulletText(line));
  }
  flush();
  if (slides.length === 0) throw new Error('没有可生成的幻灯片');
  if (slides.length === 1 && slides[0].title.trim() === '' && slides[0].bullets.length > 0) {
    slides[0].title = slides[0].bullets[0];
    slides[0].bullets = slides[0].bullets.slice(1);
  }
  return slides;
}

// 移植 markdownHeadingText：仅 "# ".."###### " 视为标题，去掉尾部 #。
function headingText(line) {
  let level = 0;
  while (level < line.length && line[level] === '#') level++;
  if (level === 0 || level > 6 || level >= line.length || line[level] !== ' ') return null;
  let text = line.slice(level + 1).trim();
  text = text.replace(/#+$/, '').trim();
  if (text === '') return null;
  return text;
}

// 移植 pdfStripInline：去掉行内强调标记。
function stripInlineMarkdown(text) {
  return String(text)
    .split('**').join('')
    .split('__').join('')
    .split('~~').join('')
    .split('`').join('')
    .trim();
}

// 去掉 Markdown 列表前缀（- * + 与 1. 序号）。注意：不在这里加 "• "——
// 幻灯片正文段自带项目符号元素，再拼符号会变成双重 "• •"。
function bulletText(line) {
  const text = stripInlineMarkdown(line);
  for (const prefix of ['- ', '* ', '+ ']) {
    if (text.startsWith(prefix)) return text.slice(prefix.length).trim();
  }
  const ordered = /^\d+[.)]\s+/.exec(text);
  if (ordered) return text.slice(ordered[0].length).trim();
  return text;
}

// 移植 xlsxSplitRow / xlsxTableSeparator：跳过 Markdown 表格的分隔行。
function splitTableRow(line) {
  let text = String(line).trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  if (text.trim() === '') return null;
  return text.split('|').map((cell) => cell.trim());
}

function tableSeparator(line) {
  const cells = splitTableRow(line);
  if (!cells || cells.length === 0) return false;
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

// 移植 pptxSplitLongSlides：Markdown 回退产生的超长要点拆续页，不截断内容。
function splitLongSlides(slides) {
  const out = [];
  for (const slide of slides) {
    if (slide.bullets.length <= PPTX_MAX_BULLETS) {
      out.push(slide);
      continue;
    }
    for (let start = 0; start < slide.bullets.length; start += PPTX_MAX_BULLETS) {
      const end = Math.min(start + PPTX_MAX_BULLETS, slide.bullets.length);
      const part = {
        title: start > 0 ? `${slide.title}（续）` : slide.title,
        bullets: slide.bullets.slice(start, end),
        paragraphs: [],
        notes: slide.notes,
        table: slide.table,
        image: slide.image,
      };
      out.push(part);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 校验（移植 pptxValidate）
// ---------------------------------------------------------------------------

function validateSlides(slides) {
  if (!Array.isArray(slides) || slides.length === 0) throw new Error('没有可生成的幻灯片');
  if (slides.length > PPTX_MAX_SLIDES) throw new Error(`幻灯片最多 ${PPTX_MAX_SLIDES} 页`);
  for (let i = 0; i < slides.length; i++) {
    const label = i + 1;
    const slide = slides[i];
    if (runeLength(slide.title) > PPTX_MAX_TEXT_RUNES) {
      throw new Error(`第 ${label} 页标题超过 ${PPTX_MAX_TEXT_RUNES} 字符`);
    }
    if (slide.bullets.length > PPTX_MAX_BULLETS) {
      throw new Error(`第 ${label} 页要点最多 ${PPTX_MAX_BULLETS} 条`);
    }
    for (const bullet of slide.bullets) {
      if (runeLength(bullet) > PPTX_MAX_TEXT_RUNES) {
        throw new Error(`第 ${label} 页要点超过 ${PPTX_MAX_TEXT_RUNES} 字符`);
      }
    }
    if (slide.paragraphs.length > PPTX_MAX_BULLETS) {
      throw new Error(`第 ${label} 页正文最多 ${PPTX_MAX_BULLETS} 段`);
    }
    for (const line of slide.paragraphs) {
      if (runeLength(line) > PPTX_MAX_TEXT_RUNES) {
        throw new Error(`第 ${label} 页正文超过 ${PPTX_MAX_TEXT_RUNES} 字符`);
      }
    }
    if (runeLength(slide.notes) > PPTX_MAX_TEXT_RUNES) {
      throw new Error(`第 ${label} 页备注超过 ${PPTX_MAX_TEXT_RUNES} 字符`);
    }
    if (slide.table) {
      const table = slide.table;
      if (table.rows.length > PPTX_MAX_TABLE_ROWS) {
        throw new Error(`第 ${label} 页表格最多 ${PPTX_MAX_TABLE_ROWS} 行`);
      }
      let cols = table.header.length;
      for (const row of table.rows) {
        if (row.length > cols) cols = row.length;
        for (const cell of row) {
          if (runeLength(cell) > PPTX_MAX_TEXT_RUNES) {
            throw new Error(`第 ${label} 页表格单元格超过 ${PPTX_MAX_TEXT_RUNES} 字符`);
          }
        }
      }
      for (const cell of table.header) {
        if (runeLength(cell) > PPTX_MAX_TEXT_RUNES) {
          throw new Error(`第 ${label} 页表格单元格超过 ${PPTX_MAX_TEXT_RUNES} 字符`);
        }
      }
      if (cols > PPTX_MAX_TABLE_COLS) {
        throw new Error(`第 ${label} 页表格最多 ${PPTX_MAX_TABLE_COLS} 列`);
      }
      if (cols === 0) throw new Error(`第 ${label} 页表格没有列`);
    }
    const empty = slide.title.trim() === ''
      && slide.bullets.length === 0
      && slide.paragraphs.length === 0
      && !slide.table
      && !slide.image
      && slide.notes.trim() === '';
    if (empty) throw new Error(`第 ${label} 页没有内容`);
  }
}

// ---------------------------------------------------------------------------
// 图片（移植 pptxDecodeImage / pptxImageSize）
// ---------------------------------------------------------------------------

function hasPngSignature(data) {
  return data.length >= 8
    && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
    && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a;
}

function hasJpegSignature(data) {
  return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
}

function decodeImageDataURI(uri) {
  const trimmed = String(uri == null ? '' : uri).trim();
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('data:')) {
    throw new Error('图片必须是 data:image/png 或 data:image/jpeg 的 base64 数据');
  }
  const comma = trimmed.indexOf(',');
  if (comma < 0) throw new Error('图片 data URI 格式不正确');
  const meta = trimmed.slice(5, comma).trim().toLowerCase();
  if (!meta.endsWith(';base64')) throw new Error('图片 data URI 必须是 base64 编码');
  const mime = meta.slice(0, -';base64'.length).trim();
  let ext;
  if (mime === 'image/png') ext = 'png';
  else if (mime === 'image/jpeg' || mime === 'image/jpg') ext = 'jpeg';
  else throw new Error('图片必须是 data:image/png 或 data:image/jpeg');
  // Node 的 base64 解码对非法字符宽容，靠签名校验降级兜住（TODO 2026-12-11, owner: 文档线——补非法 base64 用例）。
  const data = Buffer.from(trimmed.slice(comma + 1).replace(/\s+/g, ''), 'base64');
  if (ext === 'png' && !hasPngSignature(data)) throw new Error('图片内容不是有效的 PNG');
  if (ext === 'jpeg' && !hasJpegSignature(data)) throw new Error('图片内容不是有效的 JPEG');
  return { data, ext };
}

function imageSize(data) {
  if (data.length >= 24 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    if (width > 0 && height > 0) return [width, height];
    return [0, 0];
  }
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return [0, 0];
  let i = 2;
  while (i + 9 < data.length) {
    if (data[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = data[i + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (i + 3 >= data.length) break;
    const length = data.readUInt16BE(i + 2);
    if (length < 2) return [0, 0];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 >= data.length) return [0, 0];
      const height = data.readUInt16BE(i + 5);
      const width = data.readUInt16BE(i + 7);
      if (width > 0 && height > 0) return [width, height];
      return [0, 0];
    }
    i += 2 + length;
  }
  return [0, 0];
}

// ---------------------------------------------------------------------------
// 包组装（移植 renderPPTX 的 part 清单）
// ---------------------------------------------------------------------------

function writeSlidePackage(slides, docTitle) {
  const noteSlideNumbers = [];
  for (let i = 0; i < slides.length; i++) {
    if (slides[i].notes !== '') noteSlideNumbers.push(i + 1);
  }
  const hasNotes = noteSlideNumbers.length > 0;
  const slideCount = slides.length;

  const parts = [
    { name: '[Content_Types].xml', content: contentTypesXML(slideCount, noteSlideNumbers) },
    { name: '_rels/.rels', content: officeRootRelsXML('ppt/presentation.xml') },
    { name: 'docProps/core.xml', content: corePropsXML(docTitle) },
    { name: 'docProps/app.xml', content: appXML(slideCount) },
    { name: 'ppt/presentation.xml', content: presentationXML(slideCount, hasNotes) },
    { name: 'ppt/_rels/presentation.xml.rels', content: presentationRelsXML(slideCount, hasNotes) },
    { name: 'ppt/slideMasters/slideMaster1.xml', content: SLIDE_MASTER_XML },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', content: SLIDE_MASTER_RELS_XML },
    { name: 'ppt/slideLayouts/slideLayout1.xml', content: SLIDE_LAYOUT_XML },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', content: SLIDE_LAYOUT_RELS_XML },
    { name: 'ppt/theme/theme1.xml', content: THEME_XML },
    { name: 'ppt/presProps.xml', content: PRES_PROPS_XML },
    { name: 'ppt/viewProps.xml', content: VIEW_PROPS_XML },
    { name: 'ppt/tableStyles.xml', content: TABLE_STYLES_XML },
  ];

  let mediaSeq = 0;
  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i];
    let imageRel = '';
    if (slide.image) {
      mediaSeq++;
      slide.image.mediaName = `image${mediaSeq}.${slide.image.ext}`;
      imageRel = 'rId2';
      parts.push({ name: `ppt/media/${slide.image.mediaName}`, content: slide.image.data });
    }
    parts.push({ name: `ppt/slides/slide${i + 1}.xml`, content: slideXML(slide, imageRel) });
    parts.push({ name: `ppt/slides/_rels/slide${i + 1}.xml.rels`, content: slideRelsXML(slide, i + 1) });
  }

  if (hasNotes) {
    parts.push({ name: 'ppt/notesMasters/notesMaster1.xml', content: NOTES_MASTER_XML });
    parts.push({
      name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels',
      content: NOTES_MASTER_RELS_XML,
    });
    for (const number of noteSlideNumbers) {
      parts.push({ name: `ppt/notesSlides/notesSlide${number}.xml`, content: notesSlideXML(slides[number - 1]) });
      parts.push({
        name: `ppt/notesSlides/_rels/notesSlide${number}.xml.rels`,
        content: notesSlideRelsXML(number),
      });
    }
  }

  return writeZip(parts);
}

// 关系 Id 规划：rId1 母版；rId2..rId(slideCount+1) 各页；随后 presProps/viewProps/theme/tableStyles；
// 有备注时备注母版取最后的 Id（presentation.xml 与 rels 共用这一处计算，避免错位）。
function presentationRelIds(slideCount, hasNotes) {
  const presProps = slideCount + 2;
  return {
    presProps,
    viewProps: presProps + 1,
    theme: presProps + 2,
    tableStyles: presProps + 3,
    notesMaster: hasNotes ? presProps + 4 : 0,
  };
}

// ---------------------------------------------------------------------------
// 各 part 的 XML（除备注部分外逐段移植 pptx.go）
// ---------------------------------------------------------------------------

function contentTypesXML(slideCount, noteSlideNumbers) {
  const b = [XML_DECL, `<Types xmlns="${NS_CT}">`];
  b.push(`<Default Extension="rels" ContentType="${CT.rels}"/>`);
  b.push(`<Default Extension="xml" ContentType="${CT.xml}"/>`);
  b.push(`<Default Extension="png" ContentType="${CT.png}"/>`);
  b.push(`<Default Extension="jpeg" ContentType="${CT.jpeg}"/>`);
  b.push(`<Override PartName="/ppt/presentation.xml" ContentType="${CT.presentation}"/>`);
  for (let i = 1; i <= slideCount; i++) {
    b.push(`<Override PartName="/ppt/slides/slide${i}.xml" ContentType="${CT.slide}"/>`);
  }
  b.push(`<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT.slideMaster}"/>`);
  b.push(`<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT.slideLayout}"/>`);
  b.push(`<Override PartName="/ppt/theme/theme1.xml" ContentType="${CT.theme}"/>`);
  b.push(`<Override PartName="/ppt/presProps.xml" ContentType="${CT.presProps}"/>`);
  b.push(`<Override PartName="/ppt/viewProps.xml" ContentType="${CT.viewProps}"/>`);
  b.push(`<Override PartName="/ppt/tableStyles.xml" ContentType="${CT.tableStyles}"/>`);
  if (noteSlideNumbers.length > 0) {
    b.push(`<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="${CT.notesMaster}"/>`);
    for (const number of noteSlideNumbers) {
      b.push(`<Override PartName="/ppt/notesSlides/notesSlide${number}.xml" ContentType="${CT.notesSlide}"/>`);
    }
  }
  b.push(`<Override PartName="/docProps/core.xml" ContentType="${CT.core}"/>`);
  b.push(`<Override PartName="/docProps/app.xml" ContentType="${CT.extended}"/>`);
  b.push('</Types>');
  return b.join('');
}

function presentationXML(slideCount, hasNotes) {
  const ids = presentationRelIds(slideCount, hasNotes);
  const b = [XML_DECL, `<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">`];
  b.push('<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>');
  if (hasNotes) {
    b.push(`<p:notesMasterIdLst><p:notesMasterId r:id="rId${ids.notesMaster}"/></p:notesMasterIdLst>`);
  }
  b.push('<p:sldIdLst>');
  for (let i = 1; i <= slideCount; i++) {
    b.push(`<p:sldId id="${255 + i}" r:id="rId${i + 1}"/>`);
  }
  b.push('</p:sldIdLst>');
  b.push(`<p:sldSz cx="${PPTX_SLIDE_WIDTH}" cy="${PPTX_SLIDE_HEIGHT}"/>`);
  b.push('<p:notesSz cx="6858000" cy="9144000"/>');
  b.push('</p:presentation>');
  return b.join('');
}

function presentationRelsXML(slideCount, hasNotes) {
  const ids = presentationRelIds(slideCount, hasNotes);
  const b = [XML_DECL, `<Relationships xmlns="${NS_REL}">`];
  b.push(`<Relationship Id="rId1" Type="${REL_TYPE.slideMaster}" Target="slideMasters/slideMaster1.xml"/>`);
  for (let i = 1; i <= slideCount; i++) {
    b.push(`<Relationship Id="rId${i + 1}" Type="${REL_TYPE.slide}" Target="slides/slide${i}.xml"/>`);
  }
  b.push(`<Relationship Id="rId${ids.presProps}" Type="${REL_TYPE.presProps}" Target="presProps.xml"/>`);
  b.push(`<Relationship Id="rId${ids.viewProps}" Type="${REL_TYPE.viewProps}" Target="viewProps.xml"/>`);
  b.push(`<Relationship Id="rId${ids.theme}" Type="${REL_TYPE.theme}" Target="theme/theme1.xml"/>`);
  b.push(`<Relationship Id="rId${ids.tableStyles}" Type="${REL_TYPE.tableStyles}" Target="tableStyles.xml"/>`);
  if (hasNotes) {
    b.push(`<Relationship Id="rId${ids.notesMaster}" Type="${REL_TYPE.notesMaster}" Target="notesMasters/notesMaster1.xml"/>`);
  }
  b.push('</Relationships>');
  return b.join('');
}

function appXML(slideCount) {
  // 扩展属性走 ooxml.js 的 appPropsXML(application, extra)，PresentationFormat/Slides 为 PPTX 专有字段。
  return appPropsXML('Tomorrow', { PresentationFormat: '宽屏', Slides: slideCount });
}

function slideXML(slide, imageRel) {
  const b = [XML_DECL, `<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">`];
  b.push('<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>');
  let shapeId = 2;
  const titleBox = {
    x: PPTX_MARGIN_X,
    y: PPTX_TITLE_Y,
    w: PPTX_SLIDE_WIDTH - 2 * PPTX_MARGIN_X,
    h: PPTX_TITLE_H,
  };
  if (slide.title.trim() !== '') {
    b.push(textShapeXML(shapeId, '标题', titleBox, [{ text: slide.title, size: 32, bold: true, bullet: false }]));
    shapeId++;
  }
  const boxes = sectionBoxes(slide);
  if (boxes.body && (slide.bullets.length > 0 || slide.paragraphs.length > 0)) {
    const paras = [];
    for (const bullet of slide.bullets) {
      paras.push({ text: bullet, size: 18, bold: false, bullet: true });
    }
    for (const line of slide.paragraphs) {
      paras.push({ text: line, size: 18, bold: false, bullet: false });
    }
    b.push(textShapeXML(shapeId, '正文', boxes.body, paras));
    shapeId++;
  }
  if (slide.table && boxes.table) {
    b.push(tableShapeXML(shapeId, boxes.table, slide.table));
    shapeId++;
  }
  if (slide.image && boxes.image) {
    const box = fitImage(boxes.image, slide.image);
    b.push(pictureShapeXML(shapeId, box, slide.image, imageRel));
    shapeId++;
  }
  b.push('</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>');
  return b.join('');
}

// 移植 pptxSectionBoxes：标题下方按 正文/表格/图片 数量均分，最小高度 0.1 英寸。
function sectionBoxes(slide) {
  const bodyCount = slide.bullets.length + slide.paragraphs.length;
  const top = PPTX_TITLE_Y + PPTX_TITLE_H + PPTX_BODY_GAP;
  let height = PPTX_BODY_BOTTOM - top;
  if (height < 0) height = PPTX_SLIDE_HEIGHT - top;
  let sections = 0;
  if (bodyCount > 0) sections++;
  if (slide.table) sections++;
  if (slide.image) sections++;
  if (sections === 0) return { body: null, table: null, image: null };
  const gap = PPTX_SECTION_GAP;
  const available = height - gap * (sections - 1);
  let each = integerDiv(available, sections);
  if (each < PPTX_SECTION_GAP) each = PPTX_SECTION_GAP;
  let next = top;
  const box = () => {
    const out = { x: PPTX_MARGIN_X, y: next, w: PPTX_SLIDE_WIDTH - 2 * PPTX_MARGIN_X, h: each };
    next += each + gap;
    return out;
  };
  const body = bodyCount > 0 ? box() : null;
  const table = slide.table ? box() : null;
  const image = slide.image ? box() : null;
  return { body, table, image };
}

// 移植 pptxFitImage：保持比例缩放并居中。
function fitImage(box, image) {
  if (image.width <= 0 || image.height <= 0) return box;
  const scaleX = box.w / image.width;
  const scaleY = box.h / image.height;
  const scale = Math.min(scaleX, scaleY);
  let width = Math.trunc(image.width * scale);
  let height = Math.trunc(image.height * scale);
  if (width < 1) width = 1;
  if (height < 1) height = 1;
  return {
    x: box.x + integerDiv(box.w - width, 2),
    y: box.y + integerDiv(box.h - height, 2),
    w: width,
    h: height,
  };
}

function textShapeXML(id, name, box, paras) {
  const b = [];
  b.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${x(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`);
  b.push(boxXML(box));
  b.push('<p:txBody><a:bodyPr wrap="square" anchor="t"><a:normAutofit/></a:bodyPr><a:lstStyle/>');
  for (const para of paras) {
    b.push('<a:p>');
    if (para.bullet) {
      b.push('<a:pPr marL="285750" indent="-285750"><a:buFont typeface="Arial"/><a:buChar char="•"/></a:pPr>');
    }
    b.push(`<a:r><a:rPr lang="zh-CN" altLang="en-US" sz="${para.size * 100}"${para.bold ? ' b="1"' : ''}/><a:t>`);
    b.push(x(para.text));
    b.push('</a:t></a:r></a:p>');
  }
  b.push('</p:txBody></p:sp>');
  return b.join('');
}

function boxXML(box) {
  return `<p:spPr><a:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.w}" cy="${box.h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>`;
}

function tableShapeXML(id, box, table) {
  let cols = table.header.length;
  for (const row of table.rows) {
    if (row.length > cols) cols = row.length;
  }
  if (cols < 1) cols = 1;
  let rowCount = table.rows.length + (table.header.length > 0 ? 1 : 0);
  if (rowCount < 1) rowCount = 1;
  const colWidth = integerDiv(box.w, cols);
  let rowHeight = integerDiv(box.h, rowCount);
  if (rowHeight < 1) rowHeight = 1;

  const b = [];
  b.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="表格"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>`);
  b.push(`<p:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.w}" cy="${box.h}"/></p:xfrm>`);
  b.push(`<a:graphic><a:graphicData uri="${NS_TABLE}"><a:tbl>`);
  b.push(`<a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>${TABLE_STYLE_ID}</a:tableStyleId></a:tblPr>`);
  b.push('<a:tblGrid>');
  for (let i = 0; i < cols; i++) {
    b.push(`<a:gridCol w="${colWidth}"/>`);
  }
  b.push('</a:tblGrid>');
  const writeRow = (cells, header) => {
    b.push(`<a:tr h="${rowHeight}">`);
    for (let i = 0; i < cols; i++) {
      const text = i < cells.length ? cells[i] : '';
      b.push(tableCellXML(text, header));
    }
    b.push('</a:tr>');
  };
  if (table.header.length > 0) writeRow(table.header, true);
  for (const row of table.rows) writeRow(row, false);
  b.push('</a:tbl></a:graphicData></a:graphic></p:graphicFrame>');
  return b.join('');
}

function tableCellXML(text, header) {
  const bold = header ? ' b="1"' : '';
  return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" altLang="en-US" sz="1200"${bold}/><a:t>${x(text)}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
}

function pictureShapeXML(id, box, image, rel) {
  const rid = rel || 'rId2';
  const b = [];
  b.push(`<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="图片" descr="${x(image.alt)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>`);
  b.push(`<p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>`);
  b.push(`<p:spPr><a:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.w}" cy="${box.h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
  return b.join('');
}

function slideRelsXML(slide, number) {
  const b = [XML_DECL, `<Relationships xmlns="${NS_REL}">`];
  b.push(`<Relationship Id="rId1" Type="${REL_TYPE.slideLayout}" Target="../slideLayouts/slideLayout1.xml"/>`);
  let nextId = 2;
  if (slide.image && slide.image.mediaName) {
    b.push(`<Relationship Id="rId${nextId}" Type="${REL_TYPE.image}" Target="../media/${slide.image.mediaName}"/>`);
    nextId++;
  }
  if (slide.notes !== '') {
    b.push(`<Relationship Id="rId${nextId}" Type="${REL_TYPE.notesSlide}" Target="../notesSlides/notesSlide${number}.xml"/>`);
    nextId++;
  }
  b.push('</Relationships>');
  return b.join('');
}

// ---------------------------------------------------------------------------
// 备注（notes）：xagent Go 版未实现，这里补齐 notesMaster + notesSlide 最小合法结构。
// ---------------------------------------------------------------------------

function notesSlideXML(slide) {
  const paragraphs = [];
  const lines = String(slide.notes).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  for (const line of lines) {
    if (line === '' && lines.length > 1) {
      paragraphs.push('<a:p><a:endParaRPr lang="zh-CN"/></a:p>');
      continue;
    }
    paragraphs.push(`<a:p><a:r><a:rPr lang="zh-CN" altLang="en-US"/><a:t>${x(line)}</a:t></a:r></a:p>`);
  }
  if (paragraphs.length === 0) paragraphs.push('<a:p><a:endParaRPr lang="zh-CN"/></a:p>');
  return `${XML_DECL}
<p:notes xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>
${paragraphs.join('')}
</p:txBody></p:sp>
</p:spTree></p:cSld>
<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:notes>`;
}

function notesSlideRelsXML(number) {
  return `${XML_DECL}
<Relationships xmlns="${NS_REL}">
<Relationship Id="rId1" Type="${REL_TYPE.slide}" Target="../slides/slide${number}.xml"/>
<Relationship Id="rId2" Type="${REL_TYPE.notesMaster}" Target="../notesMasters/notesMaster1.xml"/>
</Relationships>`;
}

// ---------------------------------------------------------------------------
// 固定 part（逐字移植 pptx.go 常量）
// ---------------------------------------------------------------------------

const SLIDE_MASTER_RELS_XML = `${XML_DECL}
<Relationships xmlns="${NS_REL}">
<Relationship Id="rId1" Type="${REL_TYPE.slideLayout}" Target="../slideLayouts/slideLayout1.xml"/>
<Relationship Id="rId2" Type="${REL_TYPE.theme}" Target="../theme/theme1.xml"/>
</Relationships>`;

const SLIDE_LAYOUT_RELS_XML = `${XML_DECL}
<Relationships xmlns="${NS_REL}">
<Relationship Id="rId1" Type="${REL_TYPE.slideMaster}" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`;

const SLIDE_MASTER_XML = `${XML_DECL}
<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>
<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
<p:txStyles>
<p:titleStyle><a:lvl1pPr><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle>
<p:bodyStyle><a:lvl1pPr><a:defRPr sz="2800"/></a:lvl1pPr></p:bodyStyle>
<p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle>
</p:txStyles>
</p:sldMaster>`;

const SLIDE_LAYOUT_XML = `${XML_DECL}
<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank" preserve="1">
<p:cSld name="空白"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>
<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;

const PRES_PROPS_XML = `${XML_DECL}
<p:presentationPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"/>`;

const VIEW_PROPS_XML = `${XML_DECL}
<p:viewPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" lastView="sldView">
<p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>
<p:gridSpacing cx="72008" cy="72008"/>
</p:viewPr>`;

const TABLE_STYLES_XML = `${XML_DECL}
<a:tblStyleLst xmlns:a="${NS_A}" def="${TABLE_STYLE_ID}"/>`;

const NOTES_MASTER_RELS_XML = `${XML_DECL}
<Relationships xmlns="${NS_REL}">
<Relationship Id="rId1" Type="${REL_TYPE.theme}" Target="../theme/theme1.xml"/>
</Relationships>`;

const NOTES_MASTER_XML = `${XML_DECL}
<p:notesMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
<p:cSld>
<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>
<p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
<p:sp>
<p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="685800" y="1143000"/><a:ext cx="5486400" cy="3086100"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln></p:spPr>
<p:txBody><a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody>
</p:sp>
<p:sp>
<p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" sz="quarter" idx="3"/></p:nvPr></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="685800" y="4400550"/><a:ext cx="5486400" cy="3600450"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
<p:txBody><a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody>
</p:sp>
</p:spTree>
</p:cSld>
<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
<p:notesStyle><a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="1200" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:notesStyle>
</p:notesMaster>`;

const THEME_XML = `${XML_DECL}
<a:theme xmlns:a="${NS_A}" name="Office Theme">
<a:themeElements>
<a:clrScheme name="Office">
<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="44546A"/></a:dk2>
<a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
<a:accent1><a:srgbClr val="4472C4"/></a:accent1>
<a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
<a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
<a:accent4><a:srgbClr val="FFC000"/></a:accent4>
<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
<a:accent6><a:srgbClr val="70AD47"/></a:accent6>
<a:hlink><a:srgbClr val="0563C1"/></a:hlink>
<a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
</a:clrScheme>
<a:fontScheme name="Office">
<a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
</a:fontScheme>
<a:fmtScheme name="Office">
<a:fillStyleLst>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
</a:fillStyleLst>
<a:lnStyleLst>
<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
<a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
<a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
</a:lnStyleLst>
<a:effectStyleLst>
<a:effectStyle><a:effectLst/></a:effectStyle>
<a:effectStyle><a:effectLst/></a:effectStyle>
<a:effectStyle><a:effectLst/></a:effectStyle>
</a:effectStyleLst>
<a:bgFillStyleLst>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
</a:bgFillStyleLst>
</a:fmtScheme>
</a:themeElements>
</a:theme>`;
