// D1 文档实体化 · API 冒烟脚本（2026-12-12 DSH，S4 降级为 API 级联调）。
// 验证 9 个端点端到端可用（部署后跑）：
//   POST /entity（新建 v1）→ GET 列表 → GET 详情 → GET 版本列表 → GET 单版本
//   → POST versions（v2）→ POST restore v1（v3）→ PATCH 改名 → DELETE 软删 → GET 详情 410
//   + 加性回归：旧 POST /api/tomorrow/documents 仍 200 二进制
//
// 用法：node scripts/ops/doc-entity-smoke.mjs [--base http://127.0.0.1:3803] [--account beta05 --password ...]
// 先登录拿 cookie（curl -c），再逐个请求断言。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const base = (process.argv.find((a) => a.startsWith('--base=')) || '--base=http://127.0.0.1:3803').split('=')[1];
const account = (process.argv.find((a) => a.startsWith('--account=')) || '--account=beta05').split('=')[1];
const password = (process.argv.find((a) => a.startsWith('--password=')) || '--password=Tomorrow2026').split('=')[1];
const jar = path.join(os.tmpdir(), 'doc-entity-smoke-' + process.pid + '.txt');

function curl(args, timeout = 60) {
  const r = spawnSync('curl.exe', ['-s', '-b', jar, '-c', jar, ...args, '--max-time', String(timeout)], { encoding: 'utf8' });
  return { out: r.stdout || '', ok: r.status === 0 };
}
function api(method, path, body) {
  const args = ['-X', method, base + path, '-H', 'Content-Type: application/json', '-H', 'Origin: ' + base, '-H', 'X-Requested-With: fetch', '-w', '\n--CODE:%{http_code}--'];
  if (body !== undefined) args.push('-d', JSON.stringify(body));
  const r = curl(args, 120);
  const m = r.out.match(/--CODE:(\d+)--$/);
  const code = m ? Number(m[1]) : 0;
  const text = m ? r.out.slice(0, m.index) : r.out;
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON（旧二进制接口） */ }
  return { code, text, json };
}

const results = [];
function check(name, fn) {
  try {
    const r = fn();
    results.push({ name, ok: true, detail: r === undefined ? '' : String(r).slice(0, 80) });
  } catch (e) {
    results.push({ name, ok: false, detail: String(e && e.message || e).slice(0, 160) });
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

// 登录
const login = api('POST', '/api/auth/login/password', { account, password });
if (login.code !== 200) {
  console.error('登录失败：', login.code, login.text.slice(0, 200));
  process.exit(1);
}

let docId = null;
let v1Hash = null;
check('POST /entity 新建 v1', () => {
  const r = api('POST', '/api/tomorrow/documents/entity', { format: 'docx', title: '冒烟测试文档 ' + new Date().toISOString().slice(11, 19), markdown: '# 冒烟\n\n- 第一项\n- 第二项\n\n正文。' });
  assert(r.code === 201, 'http ' + r.code + ' ' + r.text.slice(0, 120));
  assert(r.json.ok === true, 'ok');
  docId = r.json.doc.docId;
  assert(r.json.version === 1, 'v1');
  return docId;
});
check('GET /entity 列表含新建', () => {
  const r = api('GET', '/api/tomorrow/documents/entity');
  assert(r.code === 200, 'http ' + r.code);
  assert(r.json.items.some((d) => d.docId === docId), '列表缺新建文档');
  return 'count=' + r.json.count;
});
check('GET /:docId 详情 + 版本', () => {
  const r = api('GET', '/api/tomorrow/documents/entity/' + docId);
  assert(r.code === 200, 'http ' + r.code);
  assert(r.json.versions.length === 1, 'versions=' + r.json.versions.length);
  v1Hash = r.json.versions[0].artifactHash;
  return 'v=' + r.json.doc.currentVersion;
});
check('POST /:docId/versions 新版本 v2', () => {
  const r = api('POST', '/api/tomorrow/documents/entity/' + docId + '/versions', { markdown: '# 冒烟改版\n\n追加一段。' });
  assert(r.code === 201, 'http ' + r.code + ' ' + r.text.slice(0, 120));
  assert(r.json.version === 2, 'v2');
  return 'v=' + r.json.version;
});
check('GET /:docId/versions 版本列表 2 条', () => {
  const r = api('GET', '/api/tomorrow/documents/entity/' + docId + '/versions');
  assert(r.code === 200, 'http ' + r.code);
  assert(r.json.versions.length === 2, 'versions=' + r.json.versions.length);
  return 'n=' + r.json.versions.length;
});
check('GET /:docId/versions/1 单版本 + 下载链接', () => {
  const r = api('GET', '/api/tomorrow/documents/entity/' + docId + '/versions/1');
  assert(r.code === 200, 'http ' + r.code);
  assert(typeof r.json.downloadUrl === 'string' && r.json.downloadUrl.includes('artifacts'), 'downloadUrl');
  return r.json.downloadUrl.slice(0, 60);
});
check('POST /:docId/versions/1/restore 恢复 → v3', () => {
  const r = api('POST', '/api/tomorrow/documents/entity/' + docId + '/versions/1/restore', {});
  assert(r.code === 201, 'http ' + r.code + ' ' + r.text.slice(0, 120));
  assert(r.json.version === 3, 'v3');
  assert(r.json.restoredFrom === 1, 'restoredFrom');
  return 'v=' + r.json.version;
});
check('PATCH /:docId 改名', () => {
  const r = api('PATCH', '/api/tomorrow/documents/entity/' + docId, { title: '冒烟改名文档' });
  assert(r.code === 200, 'http ' + r.code + ' ' + r.text.slice(0, 120));
  assert(r.json.doc.title === '冒烟改名文档', 'title');
  return r.json.doc.title;
});
check('DELETE /:docId 软删', () => {
  const r = api('DELETE', '/api/tomorrow/documents/entity/' + docId);
  assert(r.code === 200, 'http ' + r.code);
  return 'deleted';
});
check('GET /:docId 删后 410', () => {
  const r = api('GET', '/api/tomorrow/documents/entity/' + docId);
  assert(r.code === 410, 'http ' + r.code);
  return '410';
});
check('加性回归：旧 POST /api/tomorrow/documents 仍 200 二进制', () => {
  const r = curl(['-X', 'POST', base + '/api/tomorrow/documents', '-H', 'Content-Type: application/json', '-H', 'Origin: ' + base, '-H', 'X-Requested-With: fetch', '-o', '/dev/null', '-w', '%{http_code}', '-d', JSON.stringify({ format: 'docx', title: '旧接口', markdown: '# x' })]);
  assert(String(r.out).trim() === '200', 'http ' + r.out);
  return '200';
});

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log((r.ok ? '✅' : '❌') + ' ' + r.name + (r.detail ? ' | ' + r.detail : ''));
console.log('');
console.log(failed.length ? '❌ 失败 ' + failed.length + ' / ' + results.length : '✅ 全过 ' + results.length + ' / ' + results.length);
try { fs.rmSync(jar, { force: true }); } catch { /* ignore */ }
process.exit(failed.length ? 1 : 0);
