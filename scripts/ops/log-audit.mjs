#!/usr/bin/env node
// log-audit.mjs -- 隐私 P0④：日志泄露排查 + 脱敏工具（ops-only，不改产品代码、不改原日志）
//
// 检查目标（默认）：
//   - D:\chatgpt today验证路径\demo-acceptance\view-out.log / view-err.log（主访问日志）
//   - C:\todaycap\logs 下所有 log/out/err/txt 以及 pre-restart* 历史日志
//   - D:\chatgpt today验证路径\voice-bridge\out.log / err.log
//
// 三类检查：
//   1) 密钥/凭据泄露：API Key、Bearer、password=、cookie/session、私钥块、JWT、bcrypt、
//      env 式 *API_KEY=/*TOKEN=/*SECRET= 等（只在报告里计数，不打印原值）。
//   2) 个人正文泄露：从 view-data 的 messages.json / memory.json 等抽取真实文本，
//      用 12 字符滚动哈希在日志里做子串匹配（命中计数，不打印原值）。
//   3) 日志目录中的"密钥文件"：如 demo-env.local.bak-*（整份 env 明文躺在日志目录）。
//
// 脱敏（可选，默认不写原文件）：
//   node scripts/ops/log-audit.mjs --redact <src.log> --out <dst.log>
//   命中密钥规则与个人正文的行会写为 [REDACTED:<rule>] / [REDACTED:personal-text]。
//
// 退出码：0 = 干净；1 = 发现密钥/个人正文（需要处理）；2 = 参数/致命错误。
// 机器输出一律 ASCII，避免 Windows 控制台代码页乱码；--md/--json 报告按 UTF-8 写文件。
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const DEFAULT_LOGDIR = 'C:\\todaycap\\logs';
const DEFAULT_DEMO = 'D:\\chatgpt today验证路径\\demo-acceptance';
const DEFAULT_VOICE = 'D:\\chatgpt today验证路径\\voice-bridge';
const DEFAULT_DATA = 'C:\\todaycap\\view-data';
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_SCAN_BYTES = 256 * 1024 * 1024;
const PERSONAL_WINDOW = 12;

// severity: critical = 密钥/凭据；high = 个人正文；medium = 弱 PII
const SECRET_RULES = [
  { id: 'private-key-block', severity: 'critical', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
  { id: 'deepseek-like-key', severity: 'critical', re: /\bsk-[A-Za-z0-9_-]{16,}/g },
  { id: 'aws-access-key', severity: 'critical', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: 'github-token', severity: 'critical', re: /\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{16,}/g },
  { id: 'slack-token', severity: 'critical', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'bearer-token', severity: 'critical', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi },
  { id: 'authorization-header', severity: 'critical', re: /\bAuthorization\s*[:=]\s*['"]?(?:Bearer|Basic|Token)\s+[^\s'"]{6,}/gi },
  { id: 'password-assignment', severity: 'critical', re: /\b(?:password|passwd|pwd|passphrase)\s*[:=]\s*['"]?[^\s'",]{4,}/gi },
  { id: 'session-cookie', severity: 'critical', re: /\b(?:tomorrow_session|connect\.sid|PHPSESSID|sessionid)\s*=\s*[A-Za-z0-9._~+/=-]{10,}/gi },
  { id: 'jwt-token', severity: 'critical', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g },
  { id: 'bcrypt-hash', severity: 'critical', re: /\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g },
  { id: 'env-secret-line', severity: 'critical', re: /^\s*[A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|SESSION_SECRET|PRIVATE_KEY|VAPID_PRIVATE)[A-Z0-9_]*\s*=\s*\S{8,}/gm },
  { id: 'guardian-token', severity: 'critical', re: /\bGUARDIAN_TOKEN\s*[:=]\s*['"]?[^\s'"]{6,}/gi },
  { id: 'p5-session-secret', severity: 'critical', re: /\bP5_SESSION_SECRET\s*[:=]\s*['"]?[^\s'"]{6,}/gi },
  { id: 'vapid-private', severity: 'critical', re: /\bPUSH_VAPID_PRIVATE\s*[:=]\s*['"]?[^\s'"]{8,}/gi },
  { id: 'api-key-query', severity: 'critical', re: /\b(?:api_key|apikey|access_token|token)=[A-Za-z0-9._~+/=-]{16,}/gi },
  { id: 'email-address', severity: 'medium', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { id: 'cn-mobile', severity: 'medium', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { id: 'cn-id-card', severity: 'medium', re: /(?<!\d)\d{17}[\dXx](?!\d)/g },
];

const ENV_FILE_NAME_RE = /(?:^|[._-])(env|secret|credential|credentials|token|key)(?:[._-]|$)/i;
const ENV_SECRET_LINE_RE = /^\s*[A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|SESSION_SECRET|PRIVATE_KEY|VAPID_PRIVATE|P5_SESSION_SECRET|GUARDIAN_TOKEN)[A-Z0-9_]*\s*=\s*\S{8,}/m;

function parseArgs(argv) {
  const opts = {
    logDir: DEFAULT_LOGDIR,
    demoDir: DEFAULT_DEMO,
    voiceDir: DEFAULT_VOICE,
    dataDir: DEFAULT_DATA,
    jsonOut: '',
    mdOut: '',
    redact: '',
    out: '',
    maxFileBytes: MAX_FILE_BYTES,
    quiet: false,
    noPersonal: false,
  };
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--log-dir') { opts.logDir = args[++i]; continue; }
    if (a === '--demo-dir') { opts.demoDir = args[++i]; continue; }
    if (a === '--voice-dir') { opts.voiceDir = args[++i]; continue; }
    if (a === '--data-dir') { opts.dataDir = args[++i]; continue; }
    if (a === '--json') { opts.jsonOut = args[++i]; continue; }
    if (a === '--md') { opts.mdOut = args[++i]; continue; }
    if (a === '--redact') { opts.redact = args[++i]; continue; }
    if (a === '--out') { opts.out = args[++i]; continue; }
    if (a === '--max-file-bytes') { opts.maxFileBytes = Number(args[++i]) || MAX_FILE_BYTES; continue; }
    if (a === '--no-personal') { opts.noPersonal = true; continue; }
    if (a === '--quiet') { opts.quiet = true; continue; }
    if (a === '--help' || a === '-h') { opts.help = true; continue; }
    throw new Error('unknown argument: ' + a);
  }
  return opts;
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function fileSize(file) {
  try { return fs.statSync(file).size; } catch { return 0; }
}

// ---------- 收集日志文件 ----------
function collectLogFiles(opts) {
  const out = [];
  const addFile = (full, group) => {
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) return;
      out.push({ path: full, group, bytes: st.size });
    } catch { /* ignore */ }
  };
  // 主访问日志（明确点名）
  for (const name of ['view-out.log', 'view-err.log']) {
    const full = path.join(opts.demoDir, name);
    if (fs.existsSync(full)) addFile(full, 'demo-access-log');
  }
  // 日志目录：log/out/err/txt + pre-restart* + view-*
  if (opts.logDir && fs.existsSync(opts.logDir)) {
    for (const ent of fs.readdirSync(opts.logDir, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      const name = ent.name;
      if (!(/\.(log|out|err|txt)$/i.test(name) || /^pre-restart/i.test(name) || /view-(out|err)/i.test(name))) continue;
      addFile(path.join(opts.logDir, name), 'ops-log-dir');
    }
  }
  // 语音桥日志
  if (opts.voiceDir && fs.existsSync(opts.voiceDir)) {
    for (const name of ['out.log', 'err.log']) {
      const full = path.join(opts.voiceDir, name);
      if (fs.existsSync(full)) addFile(full, 'voice-bridge-log');
    }
  }
  // 去重 + 过滤超大文件
  const seen = new Set();
  return out.filter((f) => {
    const key = f.path.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return f.bytes > 0 && f.bytes <= opts.maxFileBytes;
  });
}

// ---------- 从数据目录抽取真实个人文本 ----------
const TEXT_KEYS = /^(text|title|statement|note|question|quote|summary|label|originText|content|name|other)$/i;
function collectPersonalTexts(dataDir) {
  const texts = new Set();
  const addText = (value) => {
    if (typeof value !== 'string') return;
    const t = value.trim();
    if (t.length < PERSONAL_WINDOW) return;
    if (t.length > 500) return;
    if (/^https?:\/\//i.test(t)) return;
    if (/^[0-9a-f-]{16,}$/i.test(t)) return;
    if (/^(own|user|assistant|task|conversation|run)-/i.test(t)) return;
    // 过滤泛型英文单 token（如 JSON 里的 label="conversation"），避免把构建日志里的路由名误报成人名/正文
    const hasCJK = /[\u3400-\u9fff\uf900-\ufaff]/.test(t);
    const hasSpace = /\s/.test(t);
    if (!hasCJK && !hasSpace && t.length < 24) return;
    texts.add(t);
    if (texts.size > 5000) return;
  };
  const walk = (node, depth) => {
    if (texts.size > 5000 || depth > 8 || node == null) return;
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
    if (typeof node === 'object') {
      for (const key of Object.keys(node)) {
        if (TEXT_KEYS.test(key)) addText(node[key]);
        walk(node[key], depth + 1);
      }
    }
  };
  for (const name of ['messages.json', 'memory.json', 'convos.json', 'relations.json', 'asks.json', 'ask-log.json', 'extract-pending.json', 'tck/index.json']) {
    const full = path.join(dataDir, name.replace('/', path.sep));
    const json = readJson(full);
    if (json) walk(json, 0);
  }
  // 去掉过短的探针，按 12 字符前缀去重
  const probes = new Map();
  for (const t of texts) {
    const probe = t.slice(0, Math.max(PERSONAL_WINDOW, Math.min(PERSONAL_WINDOW, t.length)));
    if (probe.length < PERSONAL_WINDOW) continue;
    if (!probes.has(probe)) probes.set(probe, t);
  }
  return probes;
}

// 12 字符多项式滚动哈希（h = h*BASE + c，可 O(1) 右移），用于 O(n) 检查日志里是否出现真实文本
const HASH_BASE = 131;
const HASH_POW = (() => {
  let p = 1;
  for (let i = 0; i < PERSONAL_WINDOW - 1; i++) p = Math.imul(p, HASH_BASE) >>> 0;
  return p;
})();
function windowHash(str, start) {
  let h = 0;
  for (let i = start; i < start + PERSONAL_WINDOW; i++) {
    h = (Math.imul(h, HASH_BASE) + (str.charCodeAt(i) & 0xffff)) >>> 0;
  }
  return h;
}
function buildProbeIndex(probes) {
  const index = new Map();
  for (const probe of probes.keys()) {
    const h = windowHash(probe, 0);
    if (!index.has(h)) index.set(h, []);
    index.get(h).push(probe);
  }
  return index;
}
function findPersonalHits(content, index, limit) {
  const hits = [];
  const n = content.length;
  if (n < PERSONAL_WINDOW) return hits;
  let h = windowHash(content, 0);
  const check = (start) => {
    const candidates = index.get(h);
    if (!candidates) return;
    for (const probe of candidates) {
      if (content.startsWith(probe, start)) { hits.push({ probe, start }); break; }
    }
  };
  check(0);
  for (let i = 1; i + PERSONAL_WINDOW <= n && hits.length < limit; i++) {
    const outChar = content.charCodeAt(i - 1) & 0xffff;
    const inChar = content.charCodeAt(i + PERSONAL_WINDOW - 1) & 0xffff;
    h = (h - Math.imul(outChar, HASH_POW)) >>> 0;
    h = (Math.imul(h, HASH_BASE) + inChar) >>> 0;
    check(i);
  }
  return hits;
}

function scanSecretPatterns(content) {
  const findings = [];
  for (const rule of SECRET_RULES) {
    rule.re.lastIndex = 0;
    let count = 0;
    let m;
    while ((m = rule.re.exec(content)) !== null) {
      count++;
      if (m.index === rule.re.lastIndex) rule.re.lastIndex++;
      if (count > 500) break;
    }
    if (count > 0) findings.push({ id: rule.id, severity: rule.severity, count });
  }
  return findings;
}

// 日志目录里"像 env 文件"的密钥文件（不是 .log，但整份配置/密钥备份丢了进来）
function findSecretFilesInLogDir(logDir) {
  const found = [];
  if (!logDir || !fs.existsSync(logDir)) return found;
  let entries;
  try { entries = fs.readdirSync(logDir, { withFileTypes: true }); } catch { return found; }
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const name = ent.name;
    const full = path.join(logDir, name);
    const isLogish = /\.(log|out|err|txt)$/i.test(name) || /^pre-restart/i.test(name);
    if (isLogish) continue;
    let content = null;
    try {
      if (fs.statSync(full).size > 512 * 1024) continue;
      content = fs.readFileSync(full, 'utf8');
    } catch { continue; }
    const nameSuspicious = ENV_FILE_NAME_RE.test(name);
    const lineSuspicious = ENV_SECRET_LINE_RE.test(content);
    if (!nameSuspicious && !lineSuspicious) continue;
    const keyNames = [...content.matchAll(/^\s*([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PRIVATE)[A-Z0-9_]*)\s*=/gm)]
      .map((m) => m[1]);
    const uniqueKeys = [...new Set(keyNames)];
    found.push({ path: full, name, bytes: fileSize(full), suspiciousName: nameSuspicious, secretLikeLines: lineSuspicious, keyNames: uniqueKeys, keyCount: uniqueKeys.length });
  }
  return found;
}

// ---------- 脱敏 ----------
function redactTo(content, index) {
  let text = content;
  let secretHits = 0;
  for (const rule of SECRET_RULES) {
    rule.re.lastIndex = 0;
    text = text.replace(rule.re, () => { secretHits++; return '[REDACTED:' + rule.id + ']'; });
  }
  let personalHits = 0;
  const personal = index ? findPersonalHits(text, index, 200) : [];
  for (const hit of personal) {
    personalHits++;
    text = text.split(hit.probe).join('[REDACTED:personal-text]');
  }
  return { text, secretHits, personalHits };
}

function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function writeFile(file, content) {
  const dir = path.dirname(file);
  if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function renderMarkdown(report) {
  const lines = [];
  lines.push('# 日志泄露审计报告 / Log Leak Audit');
  lines.push('');
  lines.push('- 生成时间: ' + report.generatedAt);
  lines.push('- 主机: ' + report.host);
  lines.push('- 扫描文件: ' + report.scannedFiles.length + '（' + report.scannedBytes + ' bytes）');
  lines.push('- 个人文本探针: ' + report.personalProbes + ' 条（来自 ' + report.dataDir + '）');
  lines.push('- 结论: **' + (report.verdict === 'clean' ? '干净（无密钥/正文泄露）' : '发现需处理项') + '**');
  lines.push('');
  lines.push('## 1. 密钥/凭据规则命中');
  lines.push('');
  if (report.secretFindings.length === 0) {
    lines.push('无（0 命中）。');
  } else {
    lines.push('| 文件 | 规则 | 严重度 | 命中数 |');
    lines.push('|---|---|---|---|');
    for (const f of report.secretFindings) lines.push('| `' + f.file + '` | ' + f.id + ' | ' + f.severity + ' | ' + f.count + ' |');
  }
  lines.push('');
  lines.push('## 2. 个人正文泄露（与 messages.json / memory.json 等真实文本匹配）');
  lines.push('');
  if (report.personalFindings.length === 0) {
    lines.push('无（0 命中）。说明主访问日志 view-out/view-err 不含聊天/记忆正文。');
  } else {
    lines.push('| 文件 | 命中条数 |');
    lines.push('|---|---|');
    for (const f of report.personalFindings) lines.push('| `' + f.file + '` | ' + f.count + ' |');
  }
  lines.push('');
  lines.push('## 3. 日志目录中的密钥文件（非 .log）');
  lines.push('');
  if (report.secretFiles.length === 0) {
    lines.push('无。');
  } else {
    lines.push('| 文件 | 大小 | 密钥变量数 |');
    lines.push('|---|---|---|');
    for (const f of report.secretFiles) lines.push('| `' + f.name + '` | ' + f.bytes + ' | ' + f.keyCount + ' |');
    lines.push('');
    lines.push('> 这些文件是整份 env / 密钥备份躺在日志目录，属于 P0 泄露面：密钥应先轮换，'
      + '再删除或移入收紧 ACL 的机密目录（不要只改 ACL 就当作已解决）。');
  }
  lines.push('');
  lines.push('## 4. 逐文件扫描明细');
  lines.push('');
  lines.push('| 文件 | 分组 | 大小 | 行数 | 密钥命中 | 正文命中 |');
  lines.push('|---|---|---|---|---|---|');
  for (const f of report.scannedFiles) {
    lines.push('| `' + f.path + '` | ' + f.group + ' | ' + f.bytes + ' | ' + f.lines + ' | ' + f.secretHits + ' | ' + f.personalHits + ' |');
  }
  lines.push('');
  lines.push('## 5. 限制');
  lines.push('');
  lines.push('- 只审计本脚本默认/指定路径下的日志文件，不覆盖未列出的临时日志。');
  lines.push('- 个人正文匹配用 12 字符前缀探针，改写过/被截断/分行的正文可能漏检。');
  lines.push('- 不打印任何密钥/正文原值；如需脱敏副本：`node scripts/ops/log-audit.mjs --redact <src> --out <dst>`。');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv); } catch (error) {
    process.stderr.write('[log-audit] ' + String(error.message) + '\n');
    return 2;
  }
  if (opts.help) {
    process.stdout.write('usage: log-audit.mjs [--log-dir D] [--demo-dir D] [--voice-dir D] [--data-dir D] [--json F] [--md F] [--no-personal] [--redact SRC --out DST]\n');
    return 0;
  }

  // 脱敏模式：只处理单个文件，不改原文件
  if (opts.redact) {
    if (!opts.out) { process.stderr.write('[log-audit] --redact requires --out <dst>\n'); return 2; }
    if (!fs.existsSync(opts.redact)) { process.stderr.write('[log-audit] src not found: ' + opts.redact + '\n'); return 2; }
    const content = readText(opts.redact);
    if (content == null) { process.stderr.write('[log-audit] cannot read: ' + opts.redact + '\n'); return 2; }
    const probes = opts.noPersonal ? new Map() : collectPersonalTexts(opts.dataDir);
    const index = buildProbeIndex(probes);
    const result = redactTo(content, index);
    writeFile(opts.out, result.text);
    process.stdout.write('[log-audit] redacted -> ' + opts.out + ' (secretHits=' + result.secretHits + ', personalHits=' + result.personalHits + ')\n');
    return 0;
  }

  const files = collectLogFiles(opts);
  const probes = opts.noPersonal ? new Map() : collectPersonalTexts(opts.dataDir);
  const probeIndex = buildProbeIndex(probes);
  const scannedFiles = [];
  const secretFindings = [];
  const personalFindings = [];
  let scannedBytes = 0;
  let budget = MAX_TOTAL_SCAN_BYTES;
  for (const file of files) {
    if (budget <= 0) break;
    const content = readText(file.path);
    if (content == null) continue;
    budget -= content.length;
    scannedBytes += file.bytes;
    const secrets = scanSecretPatterns(content);
    const personalHits = opts.noPersonal ? [] : findPersonalHits(content, probeIndex, 100);
    const lines = content.length === 0 ? 0 : content.split('\n').length;
    const secretHits = secrets.reduce((sum, s) => sum + s.count, 0);
    scannedFiles.push({ path: file.path, group: file.group, bytes: file.bytes, lines, secretHits, personalHits: personalHits.length });
    for (const s of secrets) secretFindings.push({ file: file.path, id: s.id, severity: s.severity, count: s.count });
    if (personalHits.length > 0) personalFindings.push({ file: file.path, count: personalHits.length });
  }
  const secretFiles = findSecretFilesInLogDir(opts.logDir);
  const hasCritical = secretFindings.some((f) => f.severity === 'critical') || secretFiles.length > 0;
  const hasPersonal = personalFindings.length > 0;
  const report = {
    generatedAt: new Date().toISOString(),
    host: os.hostname(),
    logDir: opts.logDir,
    dataDir: opts.dataDir,
    verdict: (hasCritical || hasPersonal) ? 'needs-action' : 'clean',
    scannedFiles,
    scannedBytes,
    personalProbes: probes.size,
    secretFindings,
    personalFindings,
    secretFiles,
    redactionCommand: 'node scripts/ops/log-audit.mjs --redact <src> --out <dst>',
  };
  if (opts.jsonOut) writeFile(opts.jsonOut, JSON.stringify(report, null, 2) + '\n');
  if (opts.mdOut) writeFile(opts.mdOut, renderMarkdown(report) + '\n');

  if (!opts.quiet) {
    process.stdout.write('[log-audit] scanned files=' + scannedFiles.length + ' bytes=' + scannedBytes + ' personalProbes=' + probes.size + '\n');
    for (const f of scannedFiles) {
      process.stdout.write('[log-audit]   ' + f.group + ' ' + path.basename(f.path) + ' bytes=' + f.bytes + ' lines=' + f.lines + ' secretHits=' + f.secretHits + ' personalHits=' + f.personalHits + '\n');
    }
    process.stdout.write('[log-audit] secretFindings=' + secretFindings.length + ' personalFindings=' + personalFindings.length + ' secretFiles=' + secretFiles.length + '\n');
    if (secretFiles.length > 0) {
      for (const f of secretFiles) process.stdout.write('[log-audit]   SECRET-FILE-IN-LOGDIR ' + f.name + ' keys=' + f.keyCount + ' (' + f.keyNames.join(',') + ')\n');
    }
    process.stdout.write('[log-audit] verdict=' + report.verdict + (report.verdict === 'clean' ? ' (no secrets / no personal text found)' : ' (needs action)') + '\n');
    if (opts.jsonOut) process.stdout.write('[log-audit] json=' + opts.jsonOut + '\n');
    if (opts.mdOut) process.stdout.write('[log-audit] md=' + opts.mdOut + '\n');
  }
  return report.verdict === 'clean' ? 0 : 1;
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
  process.stderr.write('[log-audit] fatal: ' + String((error && error.message) || error) + '\n');
  process.exitCode = 2;
});
