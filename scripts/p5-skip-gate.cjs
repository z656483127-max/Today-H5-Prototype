// p5 平台固有 skip 白名单门（cc 复核 ⑤，2026-12-08）
//
// 背景：run-p5 曾用「skip 不阻塞」兜平台差异（67e3224），虽不再恒红，但等于任何测试文件
// 新增 skip 都能悄悄放行。⑤ 改为显式白名单：manifest.allowedSkipFiles 登记「允许被跳过」的
// 测试文件，run-p5 用 JUnit reporter 的 testcase file 属性把每条 skip 归到测试文件，
// 白名单外的 skip 一律报错。
//
// 归属口径：Node 的 TAP reporter 只给 skip 总数，不给文件；JUnit reporter 的
// <testcase ... file="…"><skipped/></testcase> 才带文件，所以 run-p5 同时开两个 reporter
// （TAP 给人看，JUnit 落到临时文件给门禁用）。需要 Node >= 22.8（本机/CI 都是 Node 24）。
const path = require('node:path');

// JUnit 里 file 属性由 Node 直接写路径，正常不需要实体解码；这里做最小解码防止路径含 & 等字符。
function decodeXmlText(value) {
  return String(value).replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (match, entity) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    const code = entity[1] === 'x' || entity[1] === 'X'
      ? Number.parseInt(entity.slice(2), 16)
      : Number.parseInt(entity.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : match;
  });
}

// 从 JUnit XML 取「有 <skipped/> 的 testcase」的 file 属性（仓库相对路径，统一 / 分隔）。
// 取不到 file 记 ''（门禁视作白名单外，fail-closed）；同一文件多条 skip 保留重复，方便与 TAP 总数对账。
function skippedFilesFromJunit(xml, root, { candidates = [], readSource = null } = {}) {
  const files = [];
  const chunks = String(xml == null ? '' : xml).split(/<testcase\b/).slice(1);
  // Node 22 的 JUnit reporter 不写 file 属性（23+ 才有）：退回「用例名在哪个白名单文件的源码里」归属——
  // 只在白名单候选里找、且必须恰好命中一个文件才算，否则仍记 ''（fail-closed）。cc 12-09：云端 Node 22 上门禁恒报「<unknown>」。
  const read = readSource || ((rel) => { try { return require('node:fs').readFileSync(path.join(root, rel), 'utf8'); } catch { return ''; } });
  const sources = candidates.map((rel) => [rel, read(rel)]);
  for (const chunk of chunks) {
    if (!/<skipped\b/.test(chunk)) continue;
    const attr = /^[^>]*\bfile="([^"]*)"/.exec(chunk);
    if (attr) {
      const absolute = path.resolve(root, decodeXmlText(attr[1]));
      files.push(path.relative(root, absolute).replaceAll('\\', '/'));
      continue;
    }
    const nameAttr = /^[^>]*\bname="([^"]*)"/.exec(chunk);
    const name = nameAttr ? decodeXmlText(nameAttr[1]) : '';
    const owners = name ? sources.filter(([, src]) => src.includes(name)).map(([rel]) => rel) : [];
    files.push(owners.length === 1 ? owners[0] : '');
  }
  return files;
}

// manifest.allowedSkipFiles 自检：必须是数组、条目非空且都是已登记的测试文件、不重复。
function validateAllowedSkipFiles(manifest) {
  const list = manifest && manifest.allowedSkipFiles;
  if (!Array.isArray(list)) throw Error('p5 manifest.allowedSkipFiles 必须是数组（显式白名单，允许为空数组）');
  const registered = manifest && manifest.files && typeof manifest.files === 'object' ? manifest.files : {};
  const seen = new Set();
  for (const entry of list) {
    if (typeof entry !== 'string' || !entry.trim()) throw Error('p5 manifest.allowedSkipFiles 含非法条目：' + JSON.stringify(entry));
    if (seen.has(entry)) throw Error('p5 manifest.allowedSkipFiles 重复登记：' + entry);
    seen.add(entry);
    if (!Object.prototype.hasOwnProperty.call(registered, entry)) {
      throw Error('p5 manifest.allowedSkipFiles 含未登记测试文件：' + entry);
    }
  }
  return list;
}

// 门禁判定：skip 总数必须与 JUnit 归属条数一致，且每个 skip 文件都在白名单内；否则抛错（run-p5 打印后 exit 1）。
function assertSkippedFilesAllowed({ manifest, junitXml, skipCount, root }) {
  const allowed = validateAllowedSkipFiles(manifest);
  const skippedFiles = skippedFilesFromJunit(junitXml, root, { candidates: allowed });
  if (!Number.isSafeInteger(skipCount) || skippedFiles.length !== skipCount) {
    throw Error('p5 skip 归属无法核对：TAP skipped=' + skipCount + '，JUnit skipped 用例=' + skippedFiles.length);
  }
  const allowedSet = new Set(allowed);
  const outside = [...new Set(skippedFiles)].filter((file) => !allowedSet.has(file));
  if (outside.length) {
    throw Error('p5 白名单外 skip：' + outside.map((file) => file || '<unknown>').join(', ')
      + '（只允许跳过 ' + (allowed.length ? allowed.join(', ') : '无（allowedSkipFiles 为空）') + '）');
  }
  return { skippedFiles, allowedSkipFiles: allowed };
}

module.exports = { skippedFilesFromJunit, validateAllowedSkipFiles, assertSkippedFilesAllowed };
