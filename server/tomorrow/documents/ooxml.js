// 方式：移植 xagent ooxml.go 的公共部分，用字符串模板生成 OOXML 包级关系与文档属性。
// 类型：包根关系 _rels/.rels、核心属性 docProps/core.xml、扩展属性 docProps/app.xml、XML 文本转义。
// 时间：core.xml 的 created/modified 取生成时刻（UTC，秒级）；只作标记，不参与业务判断。
// 权重：Office 打开兼容性优先；UTF-8 无 BOM、节点顺序固定，便于快照核对与二次编辑。
// 呈现：函数返回 XML 字符串，由 zip.js 打成 OOXML 包；转义丢弃 XML 1.0 不允许的控制字符。

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOCUMENT_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const CORE_PROPERTIES_REL = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';
const EXTENDED_PROPERTIES_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties';
const CORE_PROPERTIES_NS = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties';
const EXTENDED_PROPERTIES_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties';
const DOC_PROPS_VTYPES_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes';
const DC_NS = 'http://purl.org/dc/elements/1.1/';
const DCTERMS_NS = 'http://purl.org/dc/terms/';
const DCMITYPE_NS = 'http://purl.org/dc/dcmitype/';
const XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance';
const APP_VERSION = '16.0000';

/**
 * XML 文本/属性转义：& < > " ' 五个实体；丢弃除制表符外的 0x00-0x1F 控制字符。
 * （与 xagent escapeXMLText 对齐：换行、回车也不保留，避免属性/单行文本被截断。）
 */
export function escapeXMLText(value) {
  const text = value == null ? '' : String(value);
  let out = '';
  for (const ch of text) {
    switch (ch) {
      case '&': out += '&amp;'; break;
      case '<': out += '&lt;'; break;
      case '>': out += '&gt;'; break;
      case '"': out += '&quot;'; break;
      case "'": out += '&apos;'; break;
      default: {
        if (ch.codePointAt(0) < 0x20 && ch !== '\t') continue;
        out += ch;
      }
    }
  }
  return out;
}

/**
 * 包级关系：主文档 + 核心属性 + 扩展属性（固定 rId1/rId2/rId3）。
 * target 例：'word/document.xml'、'xl/workbook.xml'、'ppt/presentation.xml'。
 */
export function officeRootRelsXML(target) {
  const targetPath = String(target ?? '');
  if (targetPath.length === 0) throw new TypeError('officeRootRelsXML 需要主文档 target');
  return `${XML_DECLARATION}
<Relationships xmlns="${RELATIONSHIPS_NS}">
<Relationship Id="rId1" Type="${OFFICE_DOCUMENT_REL}" Target="${escapeXMLText(targetPath)}"/>
<Relationship Id="rId2" Type="${CORE_PROPERTIES_REL}" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="${EXTENDED_PROPERTIES_REL}" Target="docProps/app.xml"/>
</Relationships>`;
}

/**
 * 核心属性：标题、作者（缺省 Tomorrow）与创建/修改时间（默认 now，UTC 秒级）。
 */
export function corePropsXML(title, creator = 'Tomorrow', now = new Date()) {
  const byline = String(creator ?? '').length > 0 ? creator : 'Tomorrow';
  const stamp = formatW3CDTF(now);
  return `${XML_DECLARATION}
<cp:coreProperties xmlns:cp="${CORE_PROPERTIES_NS}" xmlns:dc="${DC_NS}" xmlns:dcterms="${DCTERMS_NS}" xmlns:dcmitype="${DCMITYPE_NS}" xmlns:xsi="${XSI_NS}">
<dc:title>${escapeXMLText(title)}</dc:title>
<dc:creator>${escapeXMLText(byline)}</dc:creator>
<cp:lastModifiedBy>${escapeXMLText(byline)}</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created>
<dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified>
</cp:coreProperties>`;
}

/**
 * 扩展属性：Application + 固定 Office 兼容字段；extra 可追加格式专属字段
 * （如 pptx 的 PresentationFormat/Slides），按传入顺序写在 AppVersion 之前。
 */
export function appPropsXML(application = 'Tomorrow', extra = {}) {
  const app = String(application ?? '').length > 0 ? application : 'Tomorrow';
  const lines = [
    XML_DECLARATION,
    `<Properties xmlns="${EXTENDED_PROPERTIES_NS}" xmlns:vt="${DOC_PROPS_VTYPES_NS}">`,
    `<Application>${escapeXMLText(app)}</Application>`,
    '<DocSecurity>0</DocSecurity>',
    '<ScaleCrop>false</ScaleCrop>',
    '<SharedDoc>false</SharedDoc>',
    '<HyperlinksChanged>false</HyperlinksChanged>',
  ];
  if (extra && typeof extra === 'object') {
    for (const [key, value] of Object.entries(extra)) {
      if (value == null) continue;
      if (!/^[A-Za-z_][\w.-]*$/.test(key)) throw new TypeError(`扩展属性名不合法：${key}`);
      if (typeof value === 'boolean' || typeof value === 'number') {
        lines.push(`<${key}>${value}</${key}>`);
      } else {
        lines.push(`<${key}>${escapeXMLText(value)}</${key}>`);
      }
    }
  }
  lines.push(`<AppVersion>${APP_VERSION}</AppVersion>`, '</Properties>');
  return lines.join('\n');
}

function formatW3CDTF(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('时间无效');
  // W3CDTF：toISOString 固定毫秒，裁成秒级 2006-01-02T15:04:05Z
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
