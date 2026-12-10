// 附件读进记忆（C1 2026-12-10）：PDF / Word .docx / 纯文本 base64 → 服务端解析 → 文本 → memory.file 作业；
// 负例（加密/超大/坏文件/扫描件无字/文字超上限）明确报错且不落记录；纯文本旧路径（{name,text}）保持基线不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-file-parse-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  P5_SESSION_SECRET: 'memory-file-parse-test-secret',
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_ACTOR: 'memory-file-parse',
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_EXTRACT_PATH: path.join(dir, 'extract-pending.json'),
  TOMORROW_MEMORY_FILES_PATH: path.join(dir, 'memory-files.json'),
  RATE_LIMIT_MAX: '500',
  SCHEDULER_ENABLED: '0',
});

// 路由用 @/ 别名与 next/server：与 api-body-cap-memory.test.mjs 同一套解析钩子。
module.registerHooks({
  resolve(s, c, next) {
    if (s === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules/next/server.js')).href, shortCircuit: true };
    if (s.startsWith('@/')) {
      const p = path.join(ROOT, s.slice(2));
      for (const f of [p + '.js', path.join(p, 'index.js'), p]) if (fs.existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(s, c);
  },
});

const FP = await import('./memory/fileParse.js');
const M = await import('./application/memoryFiles.js');
const { writeZip } = await import('../tck/zip.mjs');
const { createMemoryStore } = await import('./memory.js');
const { issueSession } = await import('../p5/auth.js');
const { POST, GET } = await import('../../app/api/tomorrow/memory/files/route.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const ACTOR = process.env.TOMORROW_DEMO_ACTOR;
const TOKEN = issueSession(ACTOR);
const BASE = 'https://fixture.test';

// ---- 夹具：PDF（含中文，2540 字节）/ 加密 PDF（RC4-128，2495 字节）由 reportlab + pypdf 生成后内嵌 ----
const PDF_B64 = 'JVBERi0xLjMKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSIC9GMiAzIDAgUgo+PgplbmRvYmoKMiAwIG9iago8PAovQmFzZUZvbnQgL0hlbHZldGljYSAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvTmFtZSAvRjEgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250Cj4+CmVuZG9iagozIDAgb2JqCjw8Ci9CYXNlRm9udCAvU1RTb25nLUxpZ2h0IC9EZXNjZW5kYW50Rm9udHMgWyA8PAovQmFzZUZvbnQgL1NUU29uZy1MaWdodCAvQ0lEU3lzdGVtSW5mbyA8PAovT3JkZXJpbmcgKEdCMSkgL1JlZ2lzdHJ5IChBZG9iZSkgL1N1cHBsZW1lbnQgMAo+PiAvRFcgMTAwMCAvRm9udERlc2NyaXB0b3IgPDwKL0FzY2VudCA3NTIgL0NhcEhlaWdodCA3MzcgL0Rlc2NlbnQgLTI3MSAvRmxhZ3MgNiAvRm9udEJCb3ggWyAtMjUgLTI1NCAxMDAwIDg4MCBdIC9Gb250TmFtZSAvU1RTb25nU3RkLUxpZ2h0IAogIC9JdGFsaWNBbmdsZSAwIC9MZWFkaW5nIDE0OCAvTWF4V2lkdGggMTAwMCAvTWlzc2luZ1dpZHRoIDUwMCAvU3RlbUggOTEgL1N0ZW1WIDU4IAogIC9UeXBlIC9Gb250RGVzY3JpcHRvciAvWEhlaWdodCA1NTMKPj4gL1N1YnR5cGUgL0NJREZvbnRUeXBlMCAvVHlwZSAvRm9udCAKICAvVyBbIDEgWyAyMDcgMjcwIDM0MiA0NjcgNDYyIDc5NyA3MTAgMjM5IDM3NCBdIDEwIFsgMzc0IDQyMyA2MDUgMjM4IDM3NSAyMzggMzM0IDQ2MiBdIDE4IDI2IDQ2MiAyNyAyOCAyMzggCiAgMjkgMzEgNjA1IDMyIFsgMzQ0IDc0OCA2ODQgNTYwIDY5NSA3MzkgNTYzIDUxMSA3MjkgNzkzIAogIDMxOCAzMTIgNjY2IDUyNiA4OTYgNzU4IDc3MiA1NDQgNzcyIDYyOCAKICA0NjUgNjA3IDc1MyA3MTEgOTcyIDY0NyA2MjAgNjA3IDM3NCAzMzMgCiAgMzc0IDYwNiA1MDAgMjM5IDQxNyA1MDMgNDI3IDUyOSA0MTUgMjY0IAogIDQ0NCA1MTggMjQxIDIzMCA0OTUgMjI4IDc5MyA1MjcgNTI0IF0gODEgWyA1MjQgNTA0IDMzOCAzMzYgMjc3IDUxNyA0NTAgNjUyIDQ2NiA0NTIgCiAgNDA3IDM3MCAyNTggMzcwIDYwNSBdIF0KPj4gXSAvRW5jb2RpbmcgL1VuaUdCLVVDUzItSCAvTmFtZSAvRjIgL1N1YnR5cGUgL1R5cGUwIC9UeXBlIC9Gb250Cj4+CmVuZG9iago0IDAgb2JqCjw8Ci9Db250ZW50cyA4IDAgUiAvTWVkaWFCb3ggWyAwIDAgNTk1IDg0MiBdIC9QYXJlbnQgNyAwIFIgL1Jlc291cmNlcyA8PAovRm9udCAxIDAgUiAvUHJvY1NldCBbIC9QREYgL1RleHQgL0ltYWdlQiAvSW1hZ2VDIC9JbWFnZUkgXQo+PiAvUm90YXRlIDAgL1RyYW5zIDw8Cgo+PiAKICAvVHlwZSAvUGFnZQo+PgplbmRvYmoKNSAwIG9iago8PAovUGFnZU1vZGUgL1VzZU5vbmUgL1BhZ2VzIDcgMCBSIC9UeXBlIC9DYXRhbG9nCj4+CmVuZG9iago2IDAgb2JqCjw8Ci9BdXRob3IgKGFub255bW91cykgL0NyZWF0aW9uRGF0ZSAoRDoyMDI2MTIwOTIyNDI0MS0wOCcwMCcpIC9DcmVhdG9yIChhbm9ueW1vdXMpIC9LZXl3b3JkcyAoKSAvTW9kRGF0ZSAoRDoyMDI2MTIwOTIyNDI0MS0wOCcwMCcpIC9Qcm9kdWNlciAoUmVwb3J0TGFiIFBERiBMaWJyYXJ5IC0gXChvcGVuc291cmNlXCkpIAogIC9TdWJqZWN0ICh1bnNwZWNpZmllZCkgL1RpdGxlICh1bnRpdGxlZCkgL1RyYXBwZWQgL0ZhbHNlCj4+CmVuZG9iago3IDAgb2JqCjw8Ci9Db3VudCAxIC9LaWRzIFsgNCAwIFIgXSAvVHlwZSAvUGFnZXMKPj4KZW5kb2JqCjggMCBvYmoKPDwKL0ZpbHRlciBbIC9BU0NJSTg1RGVjb2RlIC9GbGF0ZURlY29kZSBdIC9MZW5ndGggMzM2Cj4+CnN0cmVhbQpHYXNKS2I+LHIvJjRRP2xNUnRERiZwcnVySmZSREwhZ1JUayRALS11MV8iYDtFWj4rME8tT20+R2Znck5rXilaYlolUFk8OjNZQGxbaGVkQzY1JlcjO0otbmtLOWAjK1UhIitkJkJuJWZHKnEwLltoJXJbZWgscT9fbltHR0RmSDI1IzVcSUtyZSIybVhiSDY9KU5RdTs9Klg2NSJWK3VANEktU01tc1VIZDUsLXVGbmNOTz5fcnFCXGUtdW9vQSlHbEUoTyhFSlowbWU7bl1LV3RcN28uVzxGJGc6RUZAW2JFVlAuMWZDW3QwUVdNWUduIicoME9yWGwjakBDcmpoOUg9OColPFVyMTwnVmhOaGdZZWFfYkBbQkAvXEIvbCZqUFNDNFpAbEkha1csWVN1RTY5LT8mYjBoYEAuUnRhUCwxKjdcMSZDcmppLVhNfj5lbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCA5CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDA2MSAwMDAwMCBuIAowMDAwMDAwMTAyIDAwMDAwIG4gCjAwMDAwMDAyMDkgMDAwMDAgbiAKMDAwMDAwMTE0MiAwMDAwMCBuIAowMDAwMDAxMzM1IDAwMDAwIG4gCjAwMDAwMDE0MDMgMDAwMDAgbiAKMDAwMDAwMTY2NCAwMDAwMCBuIAowMDAwMDAxNzIzIDAwMDAwIG4gCnRyYWlsZXIKPDwKL0lEIApbPGVkNmJiNGNmZGIzOTgxNTEyOTQ2NjhlNmNjY2VkNjc1PjxlZDZiYjRjZmRiMzk4MTUxMjk0NjY4ZTZjY2NlZDY3NT5dCiUgUmVwb3J0TGFiIGdlbmVyYXRlZCBQREYgZG9jdW1lbnQgLS0gZGlnZXN0IChvcGVuc291cmNlKQoKL0luZm8gNiAwIFIKL1Jvb3QgNSAwIFIKL1NpemUgOQo+PgpzdGFydHhyZWYKMjE0OQolJUVPRgo=';
const ENCRYPTED_PDF_B64 = 'JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPGI1NDgyODEyOGY+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9Db250ZW50cyA1IDAgUgovTWVkaWFCb3ggWyAwIDAgNTk1IDg0MiBdCi9SZXNvdXJjZXMgPDwKL0ZvbnQgNiAwIFIKL1Byb2NTZXQgWyAvUERGIC9UZXh0IC9JbWFnZUIgL0ltYWdlQyAvSW1hZ2VJIF0KPj4KL1JvdGF0ZSAwCi9UcmFucyA8PAo+PgovVHlwZSAvUGFnZQovUGFyZW50IDIgMCBSCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9GaWx0ZXIgWyAvQVNDSUk4NURlY29kZSAvRmxhdGVEZWNvZGUgXQovTGVuZ3RoIDMzNgo+PgpzdHJlYW0KHS6GSzd4YCbB2zEzp817sj7Wn2NcaojKz+9LnNmo2u2Spx0c4y7gmA2pSPNG5dxr+msfHI59nbi+CdAR9+XJawM0/I3zNNJaFo3VlqIsj9RmdlZIqK6C2ZbdhFIYgndvohC3Zu7cXkGo4Ipy7uNwmfCgioKT9q1JX6kjvmXDRf0bvNUHthiDCSz+YiAAW4RRzun93m4+DbKAH1sBDVDwmWwD1j/S4gTRmZSkqxFrIQAfspTnJyvEN/BpHzcbqJAjUbWjDpNXmS0nCWG8EqV74aCP8s9byXSXWu//3KpwqOX76SpQpHAnhih1XYvkg18S52UXgtQJsXaqHRLe+wCAwblocbxoMcnEbvruRrOrm88Qq8vsd9Gkw6xPVRIw7H8yngrBGIqfidFNTnztA7oMg9bW5PHj9q9jbEdnxowqbPeXXye5zqXPmd7YPhuih0ZeCmVuZHN0cmVhbQplbmRvYmoKNiAwIG9iago8PAovRjEgNyAwIFIKL0YyIDggMCBSCj4+CmVuZG9iago3IDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhCi9FbmNvZGluZyAvV2luQW5zaUVuY29kaW5nCi9OYW1lIC9GMQovU3VidHlwZSAvVHlwZTEKL1R5cGUgL0ZvbnQKPj4KZW5kb2JqCjggMCBvYmoKPDwKL0Jhc2VGb250IC9TVFNvbmctTGlnaHQKL0Rlc2NlbmRhbnRGb250cyBbIDw8Ci9CYXNlRm9udCAvU1RTb25nLUxpZ2h0Ci9DSURTeXN0ZW1JbmZvIDw8Ci9PcmRlcmluZyA8NDk5ODQ1PgovUmVnaXN0cnkgPDRmYmUxYjU4NzM+Ci9TdXBwbGVtZW50IDAKPj4KL0RXIDEwMDAKL0ZvbnREZXNjcmlwdG9yIDw8Ci9Bc2NlbnQgNzUyCi9DYXBIZWlnaHQgNzM3Ci9EZXNjZW50IC0yNzEKL0ZsYWdzIDYKL0ZvbnRCQm94IFsgLTI1IC0yNTQgMTAwMCA4ODAgXQovRm9udE5hbWUgL1NUU29uZ1N0ZC1MaWdodAovSXRhbGljQW5nbGUgMAovTGVhZGluZyAxNDgKL01heFdpZHRoIDEwMDAKL01pc3NpbmdXaWR0aCA1MDAKL1N0ZW1IIDkxCi9TdGVtViA1OAovVHlwZSAvRm9udERlc2NyaXB0b3IKL1hIZWlnaHQgNTUzCj4+Ci9TdWJ0eXBlIC9DSURGb250VHlwZTAKL1R5cGUgL0ZvbnQKL1cgWyAxIFsgMjA3IDI3MCAzNDIgNDY3IDQ2MiA3OTcgNzEwIDIzOSAzNzQgXSAxMCBbIDM3NCA0MjMgNjA1IDIzOCAzNzUgMjM4IDMzNCA0NjIgXSAxOCAyNiA0NjIgMjcgMjggMjM4IDI5IDMxIDYwNSAzMiBbIDM0NCA3NDggNjg0IDU2MCA2OTUgNzM5IDU2MyA1MTEgNzI5IDc5MyAzMTggMzEyIDY2NiA1MjYgODk2IDc1OCA3NzIgNTQ0IDc3MiA2MjggNDY1IDYwNyA3NTMgNzExIDk3MiA2NDcgNjIwIDYwNyAzNzQgMzMzIDM3NCA2MDYgNTAwIDIzOSA0MTcgNTAzIDQyNyA1MjkgNDE1IDI2NCA0NDQgNTE4IDI0MSAyMzAgNDk1IDIyOCA3OTMgNTI3IDUyNCBdIDgxIFsgNTI0IDUwNCAzMzggMzM2IDI3NyA1MTcgNDUwIDY1MiA0NjYgNDUyIDQwNyAzNzAgMjU4IDM3MCA2MDUgXSBdCj4+IF0KL0VuY29kaW5nIC9VbmlHQi1VQ1MyLUgKL05hbWUgL0YyCi9TdWJ0eXBlIC9UeXBlMAovVHlwZSAvRm9udAo+PgplbmRvYmoKOSAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8NmFjNDdkOTQ5MGRjNjBjNzc1YmRlNWM0MDQ3OWU0NDEyODZmMzY0MDlkOTM1ZTNlMGM4Y2NlNDYwZTk1NzZhND4KL1UgPDZkNjhiZTI2ZWI5NGU4ZTQwNDEyZGIxYWI5NDBjNTQ0MjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgMTAKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDE1IDAwMDAwIG4gCjAwMDAwMDAwNTkgMDAwMDAgbiAKMDAwMDAwMDExOCAwMDAwMCBuIAowMDAwMDAwMTY3IDAwMDAwIG4gCjAwMDAwMDAzNTYgMDAwMDAgbiAKMDAwMDAwMDc4MyAwMDAwMCBuIAowMDAwMDAwODI0IDAwMDAwIG4gCjAwMDAwMDA5MzEgMDAwMDAgbiAKMDAwMDAwMTg0NSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDEwCi9Sb290IDMgMCBSCi9JbmZvIDEgMCBSCi9JRCBbIDwzMjMyMzY2NjY1NjI2MjY0NjQzNTYxNjM2MTMxMzg2NDYxNjQzOTM2MzQzMzM2NjQ2MzM3NjEzNTY1MzIzOTMwPiA8MzIzMjM2NjY2NTYyNjI2NDY0MzU2MTYzNjEzMTM4NjQ2MTY0MzkzNjM0MzMzNjY0NjMzNzYxMzU2NTMyMzkzMD4gXQovRW5jcnlwdCA5IDAgUgo+PgpzdGFydHhyZWYKMjA2MAolJUVPRgo=';

function makeDocx(paragraphs) {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const body = paragraphs.map((text) => '<w:p><w:r><w:t xml:space="preserve">' + text + '</w:t></w:r></w:p>').join('');
  return writeZip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="' + W + '"><w:body>' + body + '</w:body></w:document>'],
  ]);
}

const RESUME = '张三，产品经理，现在在网易工作。\n\n喜欢跑步，每周跑三次。对花生过敏。';
const DOCX = makeDocx(['张三，产品经理，现在在网易工作。', '喜欢跑步，每周跑三次。对花生过敏。']);

// 假模型：按原文锚点给 stated 事实 + 一条推断（与 memory-files.test.mjs 同口径）
const request = async ({ messages }) => {
  const text = messages[messages.length - 1].content;
  const memories = [];
  if (text.includes('网易')) memories.push({ content: '用户在网易工作', subject: 'self', basis: 'said', evidence: '现在在网易工作' });
  if (text.includes('花生')) memories.push({ content: '用户对花生过敏', subject: 'self', basis: 'said', evidence: '对花生过敏' });
  if (text.includes('跑步')) memories.push({ content: '用户很注重健康', subject: 'self', basis: 'guess', evidence: '喜欢跑步' });
  return { ok: true, value: { memories } };
};

// ---------------- 解析层：正例 ----------------

test('解析正例：PDF（含中文）→ 文本，格式/字节数如实', async () => {
  const r = await FP.parseFileToText({ buffer: Buffer.from(PDF_B64, 'base64'), mime: 'application/pdf', name: '简历.pdf' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.format, 'pdf');
  assert.equal(r.mime, 'application/pdf');
  assert.equal(r.bytes, 2540);
  assert.match(r.text, /Memory file parser fixture/);
  assert.match(r.text, /中文报告标题/);
});

test('解析正例：Word .docx（ZIP + document.xml）→ 文本', async () => {
  const r = await FP.parseFileToText({ buffer: DOCX, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: '自我介绍.docx' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.format, 'docx');
  assert.match(r.text, /张三，产品经理，现在在网易工作/);
  assert.match(r.text, /对花生过敏/);
});

test('解析正例：纯文本字节（base64 路径）→ UTF-8 文本', async () => {
  const r = await FP.parseFileToText({ buffer: Buffer.from(RESUME, 'utf8'), mime: 'text/plain; charset=utf-8', name: 'note.txt' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.format, 'txt');
  assert.equal(r.mime, 'text/plain');
  assert.equal(r.text, RESUME);
});

// ---------------- 解析层：负例 ----------------

test('负例：加密 PDF → encrypted（明确原因，不静默）', async () => {
  const r = await FP.parseFileToText({ buffer: Buffer.from(ENCRYPTED_PDF_B64, 'base64'), mime: 'application/pdf', name: '加密.pdf' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'encrypted');
  assert.match(r.message, /密码/);
});

test('负例：坏 PDF / 坏 docx → parse_failed', async () => {
  const badPdf = await FP.parseFileToText({ buffer: Buffer.from('%PDF-1.4\nthis is not a real pdf'), mime: 'application/pdf', name: '坏.pdf' });
  assert.equal(badPdf.ok, false);
  assert.equal(badPdf.code, 'parse_failed');
  const badDocx = await FP.parseFileToText({ buffer: Buffer.from('PK\u0003\u0004garbage no document', 'latin1'), mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: '坏.docx' });
  assert.equal(badDocx.ok, false);
  assert.equal(badDocx.code, 'parse_failed');
});

test('负例：超过 5 MiB → too_large（未解析就拒绝）', async () => {
  const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024, 0x41)]);
  const r = await FP.parseFileToText({ buffer: big, mime: 'application/pdf', name: 'big.pdf' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'too_large');
  assert.match(r.message, /上限 5 MB/);
});

test('负例：加密/旧版 Word（CFB 容器）→ docx 报 encrypted，.doc 报 unsupported', async () => {
  const cfb = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
  const docx = await FP.parseFileToText({ buffer: cfb, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: '加密.docx' });
  assert.equal(docx.code, 'encrypted');
  const doc = await FP.parseFileToText({ buffer: cfb, mime: 'application/msword', name: '旧文档.doc' });
  assert.equal(doc.code, 'unsupported');
  assert.match(doc.message, /\.docx/);
});

test('负例：xlsx / 未知压缩包 → unsupported（本轮只做 PDF/Word）', async () => {
  const xlsx = writeZip([['[Content_Types].xml', '<Types/>'], ['xl/workbook.xml', '<workbook/>']]);
  const r = await FP.parseFileToText({ buffer: xlsx, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: '表.xlsx' });
  assert.equal(r.code, 'unsupported');
  assert.match(r.message, /Excel/);
  const zip = writeZip([['a.txt', 'x']]);
  assert.equal((await FP.parseFileToText({ buffer: zip, mime: 'application/zip', name: 'a.zip' })).code, 'unsupported');
});

test('负例：DOCX 声明解压后 >20 MB（zip 炸弹）→ too_large，不解压', async () => {
  const buf = Buffer.from(DOCX);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  assert.ok(eocd > 0);
  const central = buf.readUInt32LE(eocd + 16);
  assert.equal(buf.readUInt32LE(central), 0x02014b50);
  buf.writeUInt32LE(30 * 1024 * 1024, central + 24); // 只改中央目录声明的解压后大小
  assert.equal(FP.zipUncompressedSize(buf), 30 * 1024 * 1024);
  const r = await FP.parseFileToText({ buffer: buf, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: '炸弹.docx' });
  assert.equal(r.code, 'too_large');
  assert.match(r.message, /20 MB/);
});

test('负例：mime 与内容不一致 → invalid_input；扫描件无字 → no_text；解析文字超 10 万字 → text_too_large', async () => {
  const mismatch = await FP.parseFileToText({ buffer: Buffer.from(PDF_B64, 'base64'), mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: 'a.docx' });
  assert.equal(mismatch.code, 'invalid_input');
  const emptyDocx = await FP.parseFileToText({ buffer: makeDocx([]), mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: '空.docx' });
  assert.equal(emptyDocx.code, 'no_text');
  const hugeDocx = makeDocx(['a'.repeat(100001)]);
  const huge = await FP.parseFileToText({ buffer: hugeDocx, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: '长.docx' });
  assert.equal(huge.code, 'text_too_large');
  assert.match(huge.message, /100000/);
});

test('base64 严格校验：非法字符/不完整 → invalid_base64；忽略空白并接受无 padding', () => {
  assert.equal(FP.decodeBase64('@@@not-base64@@@').code, 'invalid_base64');
  assert.equal(FP.decodeBase64('a').code, 'invalid_base64');
  assert.equal(FP.decodeBase64('').code, 'invalid_base64');
  const padded = FP.decodeBase64('5L2g5aW9');
  assert.equal(padded.ok, true);
  assert.equal(padded.buffer.toString('utf8'), '你好');
  const withSpace = FP.decodeBase64('5L2g 5aW9\n');
  assert.equal(withSpace.ok, true);
});

// ---------------- 应用层：附件进记忆 ----------------

test('应用层：base64 docx 上传 → 解析入记忆（来源「文件 · 名」）、记录带 format/mime/bytes', async () => {
  const actor = 'mf-binary-docx';
  const r = await M.addMemoryFileBinary(actor, { name: '自我介绍.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: DOCX.toString('base64') }, { request });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.file.status, 'reading');
  assert.equal(r.file.format, 'docx');
  assert.equal(r.file.mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(r.file.bytes, DOCX.length);
  const done = await M.memoryFileJob(r.file.fileId);
  assert.equal(done.ok, true, JSON.stringify(done));
  const facts = createMemoryStore().list({ actor, scope: 'global' }).items;
  assert.deepEqual(facts.map((f) => [f.text, f.source]).sort(), [['用户在网易工作', '文件 · 自我介绍.docx'], ['用户对花生过敏', '文件 · 自我介绍.docx']]);
  const list = M.listMemoryFiles(actor).items;
  assert.equal(list[0].status, 'done');
  assert.equal(list[0].format, 'docx');
  assert.equal(list[0].text, undefined, '列表不带原文');
  assert.equal(M.getMemoryFile(actor, r.file.fileId).text.includes('对花生过敏'), true);
});

test('应用层：base64 纯文本上传 → format=txt；纯文本旧路径 {name,text} 基线不变', async () => {
  const actor = 'mf-binary-text';
  const r = await M.addMemoryFileBinary(actor, { name: '简历.txt', mime: 'text/plain', base64: Buffer.from(RESUME, 'utf8').toString('base64') }, { request });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.file.format, 'txt');
  await M.memoryFileJob(r.file.fileId);
  const legacy = M.addMemoryFile(actor, { name: '旧路径.md', text: RESUME }, { request });
  assert.equal(legacy.ok, true);
  assert.equal(legacy.file.format, undefined, '旧路径不多出字段');
  await M.memoryFileJob(legacy.file.fileId);
  const items = M.listMemoryFiles(actor).items;
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((x) => x.status).sort(), ['done', 'done']);
});

test('应用层：解析失败不落记录（加密/超大/坏文件/坏 base64）', async () => {
  const actor = 'mf-binary-neg';
  const before = M.listMemoryFiles(actor).items.length;
  const enc = await M.addMemoryFileBinary(actor, { name: '加密.pdf', mime: 'application/pdf', base64: ENCRYPTED_PDF_B64 }, { request });
  assert.equal(enc.code, 'encrypted');
  const bad = await M.addMemoryFileBinary(actor, { name: '坏.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4 nope').toString('base64') }, { request });
  assert.equal(bad.code, 'parse_failed');
  const big = await M.addMemoryFileBinary(actor, { name: 'big.pdf', mime: 'application/pdf', base64: Buffer.alloc(5 * 1024 * 1024 + 1, 0x41).toString('base64') }, { request });
  assert.equal(big.code, 'too_large');
  const junk = await M.addMemoryFileBinary(actor, { name: 'x.txt', base64: '@@@' }, { request });
  assert.equal(junk.code, 'invalid_base64');
  const tiny = await M.addMemoryFileBinary(actor, { name: '一个字.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: makeDocx(['x']).toString('base64') }, { request });
  assert.equal(tiny.code, 'no_text', '解析出的文字太少也按 no_text 处理，不落记录');
  assert.equal(M.listMemoryFiles(actor).items.length, before, '失败的上传不留半截记录');
});

// ---------------- 路由契约（给 cc 的接口口径） ----------------

function postJson(body, { token = TOKEN } = {}) {
  return new Request(BASE + '/api/tomorrow/memory/files', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-p5-session': token } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('路由：POST {name,mime,base64} → 202，返回 file.format/mime；GET 列表可见', async () => {
  const res = await POST(postJson({ name: '路由.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: DOCX.toString('base64') }));
  assert.equal(res.status, 202);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.object, 'memory_file');
  assert.equal(data.file.format, 'docx');
  const list = await (await GET(new Request(BASE + '/api/tomorrow/memory/files', { headers: { 'x-p5-session': TOKEN } }))).json();
  assert.ok(list.items.some((x) => x.fileId === data.file.fileId && x.format === 'docx'));
});

test('路由：加密 PDF → 422 + memory_files.encrypted；坏 PDF → 422 + memory_files.parse_failed', async () => {
  const enc = await POST(postJson({ name: '加密.pdf', mime: 'application/pdf', base64: ENCRYPTED_PDF_B64 }));
  assert.equal(enc.status, 422);
  assert.equal((await enc.json()).code, 'memory_files.encrypted');
  const bad = await POST(postJson({ name: '坏.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4 nope').toString('base64') }));
  assert.equal(bad.status, 422);
  assert.equal((await bad.json()).code, 'memory_files.parse_failed');
});

test('路由：text 与 base64 同时传 → 400；未登录 → 401；超过 8 MiB 请求体 → 413', async () => {
  const both = await POST(postJson({ name: 'a.txt', text: 'abc', base64: 'YWJj' }));
  assert.equal(both.status, 400);
  assert.equal((await both.json()).code, 'memory_files.invalid_input');
  const anon = await POST(postJson({ name: 'a.txt', text: 'abc' }, { token: null }));
  assert.equal(anon.status, 401);
  const huge = await POST(postJson({ name: 'a.txt', text: 'x'.repeat(8 * 1024 * 1024 + 1024) }));
  assert.equal(huge.status, 413);
});

test('契约锁：路由体上限 8 MiB、走 addMemoryFileBinary，且旧 {name,text} 路径仍在', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app/api/tomorrow/memory/files/route.js'), 'utf8');
  assert.match(src, /MEMORY_FILE_BODY_MAX = 8 \* 1024 \* 1024/);
  assert.match(src, /addMemoryFileBinary/);
  assert.match(src, /addMemoryFile\(session\.actor, \{ name: body\.name, text: body\.text \}\)/);
});
