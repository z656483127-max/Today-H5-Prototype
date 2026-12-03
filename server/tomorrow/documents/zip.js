// 方式：node:zlib 的 deflateRawSync 压缩 + 手写 local header / central directory / EOCD，零第三方依赖。
// 类型：OOXML 包写入（writeZip）与读取（readZipNames/readZipEntries），条目内容 string|Buffer|Uint8Array。
// 时间：一次写出；归档时间戳取调用方 mtime（默认生成时刻），只作标记，不参与业务判断。
// 权重：字节正确性优先（CRC32 自实现、UTF-8 文件名 flag bit 11、store/deflate 双模式），压缩率次之。
// 呈现：Buffer 直接交给 files 契约；读取函数用于自测核对条目清单与内容，不写文件系统。

import { deflateRawSync, inflateRawSync } from 'node:zlib';

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;

const ZIP_VERSION = 20; // 2.0：支持 deflate 与 UTF-8 文件名
const UTF8_FLAG = 0x0800; // general purpose bit 11
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

// CRC-32（IEEE 802.3，poly 0xEDB88320），逐字节查表，与标准 zip 校验一致。
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function toBuffer(content) {
  if (Buffer.isBuffer(content)) return content;
  if (typeof content === 'string') return Buffer.from(content, 'utf8');
  if (content instanceof Uint8Array) return Buffer.from(content);
  throw new TypeError('zip 条目内容必须是 string、Buffer 或 Uint8Array');
}

function normalizeName(name) {
  if (typeof name !== 'string' || name.length === 0) {
    throw new TypeError('zip 条目缺少显式 name');
  }
  if (name.includes('\u0000')) throw new TypeError(`zip 条目名含 NUL：${name}`);
  if (name.includes('\\')) throw new TypeError(`zip 条目名必须用 / 分隔：${name}`);
  if (name.startsWith('/') || /^[A-Za-z]:\//.test(name)) {
    throw new TypeError(`zip 条目名不能是绝对路径：${name}`);
  }
  if (name.split('/').includes('..')) throw new TypeError(`zip 条目名不能越级：${name}`);
  return name;
}

function dosDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('mtime 不是有效时间');
  let year = date.getFullYear();
  if (year < 1980) year = 1980;
  else if (year > 2107) year = 2107;
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    date: ((year - 1980) << 9) | (month << 5) | day,
  };
}

function decodeName(bytes, flags) {
  if ((flags & UTF8_FLAG) !== 0) return bytes.toString('utf8');
  const utf8 = bytes.toString('utf8');
  return utf8.includes('\ufffd') ? bytes.toString('latin1') : utf8;
}

function findEndOfCentralDirectory(buffer) {
  const last = buffer.length - 22;
  const first = Math.max(0, buffer.length - 22 - MAX_UINT16);
  for (let i = last; i >= first; i -= 1) {
    if (buffer.readUInt32LE(i) !== END_OF_CENTRAL_DIRECTORY_SIGNATURE) continue;
    const commentLength = buffer.readUInt16LE(i + 20);
    if (i + 22 + commentLength === buffer.length) return i;
  }
  throw new Error('不是有效的 ZIP：未找到 EOCD 记录');
}

function parseCentralDirectory(input) {
  const buffer = toBuffer(input);
  const eocd = findEndOfCentralDirectory(buffer);
  const disk = buffer.readUInt16LE(eocd + 4);
  const centralDisk = buffer.readUInt16LE(eocd + 6);
  if (disk !== 0 || centralDisk !== 0) throw new Error('不支持分卷 ZIP');
  const count = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (count === MAX_UINT16 || directorySize === MAX_UINT32 || directoryOffset === MAX_UINT32) {
    throw new Error('不支持 ZIP64');
  }
  if (directoryOffset + directorySize > buffer.length) throw new Error('ZIP central directory 越界');

  const entries = [];
  let offset = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length) throw new Error('ZIP central directory 截断');
    if (buffer.readUInt32LE(offset) !== CENTRAL_DIRECTORY_SIGNATURE) {
      throw new Error(`ZIP central directory 第 ${index + 1} 条签名不符`);
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const end = offset + 46 + nameLength + extraLength + commentLength;
    if (end > buffer.length) throw new Error('ZIP central directory 条目越界');
    const name = decodeName(buffer.subarray(offset + 46, offset + 46 + nameLength), flags);
    entries.push({
      name,
      flags,
      method,
      crc32: buffer.readUInt32LE(offset + 16),
      compressedSize: buffer.readUInt32LE(offset + 20),
      uncompressedSize: buffer.readUInt32LE(offset + 24),
      localHeaderOffset: buffer.readUInt32LE(offset + 42),
    });
    offset = end;
  }
  return entries;
}

/**
 * CRC-32（IEEE）自实现，返回无符号 32 位整数。
 */
export function crc32(content) {
  const bytes = toBuffer(content);
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 手写 ZIP：按 parts 顺序写 local file header + 数据，再写 central directory 与 EOCD。
 * options.compress: 'auto'（默认，deflate 变小才用）| 'deflate' | 'store'
 * options.mtime: Date | number | string，默认当前时间；只影响归档时间戳。
 * 返回可直接入库/下载的 Buffer（UTF-8 文件名，flag bit 11）。
 */
export function writeZip(parts, options = {}) {
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new TypeError('writeZip 需要至少一个条目');
  }
  if (parts.length > MAX_UINT16) throw new RangeError('ZIP 条目数超过 65535');
  const compress = options.compress ?? 'auto';
  if (!['auto', 'deflate', 'store'].includes(compress)) {
    throw new TypeError(`不支持的 compress 选项：${compress}`);
  }
  const { time, date } = dosDateTime(options.mtime ?? new Date());

  const seen = new Set();
  const entries = parts.map((part) => {
    const name = normalizeName(part?.name);
    if (seen.has(name)) throw new Error(`zip 条目名重复：${name}`);
    seen.add(name);
    const raw = toBuffer(part?.content ?? '');
    const nameBytes = Buffer.from(name, 'utf8');
    let method = METHOD_STORE;
    let data = raw;
    if (compress !== 'store' && raw.length > 0) {
      const deflated = deflateRawSync(raw);
      if (compress === 'deflate' || deflated.length < raw.length) {
        method = METHOD_DEFLATE;
        data = deflated;
      }
    }
    return { name, nameBytes, raw, method, data, crc: crc32(raw) };
  });

  let localBytes = 0;
  let centralBytes = 0;
  for (const entry of entries) {
    localBytes += 30 + entry.nameBytes.length + entry.data.length;
    centralBytes += 46 + entry.nameBytes.length;
  }
  const totalBytes = localBytes + centralBytes + 22;
  if (totalBytes > MAX_UINT32) throw new RangeError('ZIP 超过 4GiB，未实现 ZIP64');

  const output = Buffer.alloc(totalBytes);
  let cursor = 0;

  for (const entry of entries) {
    const localOffset = cursor;
    output.writeUInt32LE(LOCAL_FILE_HEADER_SIGNATURE, cursor);
    output.writeUInt16LE(ZIP_VERSION, cursor + 4);
    output.writeUInt16LE(UTF8_FLAG, cursor + 6);
    output.writeUInt16LE(entry.method, cursor + 8);
    output.writeUInt16LE(time, cursor + 10);
    output.writeUInt16LE(date, cursor + 12);
    output.writeUInt32LE(entry.crc, cursor + 14);
    output.writeUInt32LE(entry.data.length, cursor + 18);
    output.writeUInt32LE(entry.raw.length, cursor + 22);
    output.writeUInt16LE(entry.nameBytes.length, cursor + 26);
    output.writeUInt16LE(0, cursor + 28);
    cursor += 30;
    entry.nameBytes.copy(output, cursor);
    cursor += entry.nameBytes.length;
    entry.data.copy(output, cursor);
    cursor += entry.data.length;
    entry.localHeaderOffset = localOffset;
  }

  const centralOffset = cursor;
  for (const entry of entries) {
    output.writeUInt32LE(CENTRAL_DIRECTORY_SIGNATURE, cursor);
    output.writeUInt16LE(ZIP_VERSION, cursor + 4); // version made by
    output.writeUInt16LE(ZIP_VERSION, cursor + 6); // version needed
    output.writeUInt16LE(UTF8_FLAG, cursor + 8);
    output.writeUInt16LE(entry.method, cursor + 10);
    output.writeUInt16LE(time, cursor + 12);
    output.writeUInt16LE(date, cursor + 14);
    output.writeUInt32LE(entry.crc, cursor + 16);
    output.writeUInt32LE(entry.data.length, cursor + 20);
    output.writeUInt32LE(entry.raw.length, cursor + 24);
    output.writeUInt16LE(entry.nameBytes.length, cursor + 28);
    output.writeUInt16LE(0, cursor + 30); // extra length
    output.writeUInt16LE(0, cursor + 32); // comment length
    output.writeUInt16LE(0, cursor + 34); // disk start
    output.writeUInt16LE(0, cursor + 36); // internal attributes
    output.writeUInt32LE(0, cursor + 38); // external attributes
    output.writeUInt32LE(entry.localHeaderOffset, cursor + 42);
    cursor += 46;
    entry.nameBytes.copy(output, cursor);
    cursor += entry.nameBytes.length;
  }

  output.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, cursor);
  output.writeUInt16LE(0, cursor + 4);
  output.writeUInt16LE(0, cursor + 6);
  output.writeUInt16LE(entries.length, cursor + 8);
  output.writeUInt16LE(entries.length, cursor + 10);
  output.writeUInt32LE(centralBytes, cursor + 12);
  output.writeUInt32LE(centralOffset, cursor + 16);
  output.writeUInt16LE(0, cursor + 20);
  cursor += 22;

  if (cursor !== output.length) throw new Error('ZIP 长度计算不一致');
  return output;
}

// 兼容同目录 xlsx.js/pptx.js 的适配契约：createZip 别名与默认导出都指向 writeZip。
export const createZip = writeZip;
export default writeZip;

/**
 * 读取 central directory 列出条目名（自测/校验用，不检查内容 CRC）。
 */
export function readZipNames(input) {
  return parseCentralDirectory(input).map((entry) => entry.name);
}

/**
 * 读取全部条目并解压（自测/校验用）：校验 local header、尺寸与 CRC32。
 * 返回 [{ name, method, crc32, compressedSize, uncompressedSize, content: Buffer }]。
 */
export function readZipEntries(input) {
  const buffer = toBuffer(input);
  return parseCentralDirectory(buffer).map((entry) => {
    const offset = entry.localHeaderOffset;
    if (offset + 30 > buffer.length) throw new Error(`ZIP 条目 ${entry.name} local header 越界`);
    if (buffer.readUInt32LE(offset) !== LOCAL_FILE_HEADER_SIGNATURE) {
      throw new Error(`ZIP 条目 ${entry.name} local header 签名不符`);
    }
    if ((entry.flags & 0x0001) !== 0) throw new Error(`ZIP 条目 ${entry.name} 已加密，不支持`);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const start = offset + 30 + nameLength + extraLength;
    const end = start + entry.compressedSize;
    if (end > buffer.length) throw new Error(`ZIP 条目 ${entry.name} 数据越界`);
    const raw = buffer.subarray(start, end);
    let content;
    if (entry.method === METHOD_STORE) {
      content = Buffer.from(raw);
    } else if (entry.method === METHOD_DEFLATE) {
      content = inflateRawSync(raw);
    } else {
      throw new Error(`ZIP 条目 ${entry.name} 压缩方法 ${entry.method} 不支持`);
    }
    if (content.length !== entry.uncompressedSize) {
      throw new Error(`ZIP 条目 ${entry.name} 解压长度不符`);
    }
    if (crc32(content) !== entry.crc32) {
      throw new Error(`ZIP 条目 ${entry.name} CRC32 校验失败`);
    }
    return {
      name: entry.name,
      method: entry.method,
      crc32: entry.crc32,
      compressedSize: entry.compressedSize,
      uncompressedSize: entry.uncompressedSize,
      content,
    };
  });
}
