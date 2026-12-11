// 审核②（2026-12-07）内测部署开关正确值回归：
//   · MANAGE_BYPASS=0：内部端点不暴露（管理队列恢复轮询/管理接口随之关）；
//   · ROUTINES_TICK=1 / TASK_REAPER_TICK=1：cc 决定内测显式开，不经 MANAGE_BYPASS=1 联动；
//   · TCK_DAILY_LIMIT=12：checklist 口径；
//   · TOMORROW_AGENT_TASKS=1：2026-12-08 DSH #14（AGENT-ROLES §9 后台任务上线；代码默认 0，部署清单显式开）；
//   · TOMORROW_RELATION_EXTRACT=1：2026-12-09 KG-01（B3 图谱自动生长「写」闸；代码默认 0，此前只靠父 shell 继承，
//     重启即回退——纳入唯一清单后三条重启路径都显式注入；回滚 = 清单/demo .env.local 改 0 + 重启）；
//   · LABEL_PRODUCER_ENABLED=1 + 8 个「清单外线上已开」feature-flag：2026-12-09 清单受管化（batch-1）——
//     LABEL_PRODUCER 按部署单附 C 第 4 步显式 1；CARD_SCHEMA_V2/FEED_BATCHES/REAL_MODEL_ENABLED/
//     TOMORROW_AUTHN_ENABLED/TOMORROW_AUTHN_ALLOW_HTTP_*/TOMORROW_ASR_ENABLED/TOMORROW_TTS_ENABLED
//     此前只在 demo .env.local（-Check 不覆盖），现纳入清单受管；3 个 runtime 聊天开关与 DEEPSEEK_THINKING
//     仍不进清单（运行时/模型档，口径见 docs/deployment-flags.md「清单边界」与内测开关值 §13.5）；
//   · runtime-switches.ps1 内置兜底与唯一清单 runtime-switches.json 逐键一致（换机/清单缺失不回退）；
//   · 三条重启路径（start-all / sync-demo）都接同一清单，且脚本不内置弱固定 GUARDIAN_TOKEN；
//   · 2026-12-10 全家桶 5 开关（cc 复审 P0）：TOMORROW_DS_FILES / TOMORROW_OCR_ENABLED / TOMORROW_SUITE_WEB_TOOLS
//     本批进受管清单（ASR/TTS 已于 2026-12-09 batch-1 受管），内测值统一 1，清单 30 → 34 键。
//     口径差异必须记住：前三键代码是「≠'0' 即开」（默认开），ASR/TTS 是「==='1' 才开」（默认关）。
// 口径文档：docs/plan/内测开关值-20261207.md；部署单 ⑥ / 附 C。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

// 内测口径的唯一开关值表（改值 = 改清单 + 本测试 + 文档，三处一起）
const EXPECTED = {
  TCK_CARD: '1',
  TCK_PREGEN: '1',
  QA_CARD_V2: '1',
  MANAGE_BYPASS: '0',
  ROUTINES_TICK: '1',
  TASK_REAPER_TICK: '1',
  TOMORROW_EXTRACT_MODEL: '1',
  TCK_DAILY_LIMIT: '12',
  TOMORROW_AGENT_TASKS: '1',
  TOMORROW_PROACTIVE_SHADOW: '1',
  TOMORROW_VERIFIER: '1',
  TOMORROW_RELATION_EXTRACT: '1',
  TCK_SOURCE_CALENDAR: '1',
  TCK_SOURCE_RELATIONS: '1',
  TCK_SOURCE_VOICENOTES: '1',
  PUSH_JUDGE_DRYRUN: '1',
  LABEL_PRODUCER_ENABLED: '1',
  CARD_SCHEMA_V2: '1',
  FEED_BATCHES: '1',
  REAL_MODEL_ENABLED: '1',
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_AUTHN_ALLOW_HTTP_LAN: '1',
  TOMORROW_ASR_ENABLED: '1',
  TOMORROW_TTS_ENABLED: '1',
  TASK_RETRY_BACKOFF: '1',
  TOMORROW_PROMPT_PREFIX_CACHE: '1',
  REAL_OBSERVATION_ENABLED: '1',
  TOMORROW_MEMORY_AUTO_COMMIT: '1',
  TCK_SOURCE_SEASON: '1',
  TOMORROW_DS_FILES: '1',
  TOMORROW_OCR_ENABLED: '1',
  TOMORROW_SUITE_WEB_TOOLS: '1',
  TOMORROW_TASK_OFFICIAL_FETCH: '1',
  TOMORROW_RUNTIME_V1: '1',
  TOMORROW_PLAN_V1: '0',
  TOMORROW_QUALITY_V1: '1',
  TOMORROW_CHAT_TOOL_LOOP: '1',
  TOMORROW_CHAT_LOOP_MAX_MS: '120000',
  TOMORROW_INTERRUPT_BUDGET: '1',
  TOMORROW_MEMORY_MERGE: '1',
  TOMORROW_EVAL_INBOX: '1',
  TOMORROW_CHAT_FILES: '1',
  TOMORROW_CALC_TOOLS: '1',
  TOMORROW_MEMORY_CHANGES: '1',
  TOMORROW_MEMORY_TASK_LINK: '1',
  TOMORROW_MEMORY_TOPICS: '1',
  TOMORROW_STORE_MESSAGES: 'dual',
  TOMORROW_SQLITE_PATH: 'C:/todaycap/view-data/tomorrow.sqlite',
  TOMORROW_CHAT_DETACH: '1',
  TOMORROW_CONNECTORS_V1: '1',
  TOMORROW_MODEL_FALLBACK: '1',
  TOMORROW_ACT_OUTCOME_V2: '1',
  TOMORROW_ADMISSION_STATE_V2: '1',
  TOMORROW_ADMISSION_VISIBILITY: '1',
  TOMORROW_DELIVERY_OUTCOME_JOURNAL: '1',
  TOMORROW_EVENT_CONTRACT_V2: '1',
  TOMORROW_FAIR_FEED: '1',
  TOMORROW_IMPORTANCE_DEFERRAL_MAX: '3',
  TOMORROW_IMPORTANCE_LEDGER: '1',
  TOMORROW_RELAY_V2: '1',
  TOMORROW_SOURCE_RUNS: '1',
  TOMORROW_STORE_USAGE: 'dual',
  TOMORROW_STORE_AGENT_TASKS: 'dual',
  TOMORROW_BUNDLE_LOOP: '1',
  TOMORROW_THRESHOLD_TUNE: '1',
};

test('唯一清单：66 键固定值（MANAGE_BYPASS=0、例程/租约/后台任务/图谱抽取/统一入口=1、TCK_DAILY_LIMIT=12、三源内测开、观察期默认开、批次2 三键=1、全家桶 5 开关=1）', () => {
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  for (const [key, value] of Object.entries(EXPECTED)) {
    assert.equal(manifest.switches[key], value, key + ' 必须 = ' + value);
  }
  assert.deepEqual(Object.keys(manifest.switches).sort(), Object.keys(EXPECTED).sort(), '66 键清单不得增减（增减需同步文档/验证）');
});

test('runtime-switches.ps1 内置兜底值与 JSON 清单逐键一致（清单缺失时同口径）', () => {
  const source = read('scripts', 'ops', 'runtime-switches.ps1');
  const block = /\$script:RuntimeSwitchBuiltinDefaults = \[ordered\]@\{([\s\S]*?)\n\}/.exec(source);
  assert.ok(block, '内置兜底块必须存在');
  for (const [key, value] of Object.entries(EXPECTED)) {
    assert.match(block[1], new RegExp("'" + key + "'\\s*=\\s*'" + value + "'"), key + ' 兜底值必须与清单一致');
  }
  // ps1 唯一清单键列表必须与 JSON 逐键一致（顺序 = 文档/日志顺序；漏一个键 = 该键重启即回退）
  const listBlock = /\$script:RuntimeSwitchKeys = @\(([\s\S]*?)\n\)/.exec(source);
  assert.ok(listBlock, 'ps1 键列表必须存在');
  const ps1Keys = [...listBlock[1].matchAll(/'([A-Z][A-Z0-9_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(ps1Keys, Object.keys(EXPECTED), 'ps1 键列表必须与唯一清单同键同序（66 键）');
});

test('部署脚本单源接入清单，且不再内置弱固定 GUARDIAN_TOKEN（强随机 ≥32 字符）', () => {
  for (const file of ['start-all.ps1', 'sync-demo.ps1']) {
    const source = read('scripts', 'ops', file);
    assert.match(source, /runtime-switches\.ps1/, file + ' 必须走唯一清单（dot-source runtime-switches.ps1）');
    // 只禁止"把样例弱值赋给 GUARDIAN_TOKEN"的代码（注释里作为反例提及不算内置）
    assert.doesNotMatch(source, /GUARDIAN_TOKEN\s*=\s*['"]fixture-guardian-secret['"]/, file + ' 不得内置 fixture-guardian-secret 弱固定 token');
    assert.match(source, /GUARDIAN_TOKEN/, file + ' 必须解析 GUARDIAN_TOKEN（内部端点鉴权）');
  }
  const startAll = read('scripts', 'ops', 'start-all.ps1');
  assert.match(startAll, /Read-FileGuardianToken/, 'start-all 需按 demo .env.local → 主仓 .env.local 顺序解析 token');
  assert.match(startAll, /\.Length -lt 32/, 'start-all 需拦截 <32 字符的弱 token');
  const syncDemo = read('scripts', 'ops', 'sync-demo.ps1');
  assert.match(syncDemo, /\$mainEnvFile = Join-Path \$SRC '\.env\.local'/, 'sync-demo 需在 demo 未配时回退主仓 .env.local');
  assert.match(syncDemo, /\.Length -lt 32/, 'sync-demo 需拦截 <32 字符的弱 token');
});

// ---- INF-03（2026-12-08）：今天卡片补信息源三键（calendar/relations/voiceNotes）可运维 ----
// 背景：三源默认关是代码既定行为（sources/index.mjs 的 EXTRA_SOURCES 过滤），但 env-registry 的
// TCK_SOURCE_ 前缀族描述只列连接器 ID、不列这三个名字，且唯一运行态开关清单里没有它们 → 运维按
// registry 开不出来（audit full-audit-①②线 C-04）。INF-03 修复口径：前缀族描述写清三个名字 + 进唯一清单
// + .env.example/运维值表可查。2026-12-09 批次2：实现/测评已过，内测由清单显式开 1（0→1），回滚 = 改 0 重启
// 回到"与既有 3 源逐字一致"的冻结口径（extra-sources.test.mjs 锁开/关两态）。注意：env-registry 登记门对
// "登记无陈旧项"要求源码以字面量/可解析动态键出现，三键走 env[sourceFlag(...)] 前缀族（不是逐字面量），
// 所以只加前缀族描述、不再逐键复登一遍（否则同一名字被前缀族+单列双重登记，且单列条目会被陈旧项门判红）。
test('INF-03 三源开关可运维：env-registry 前缀族写明三名字 + 唯一清单内测开 1 + 代码同口径', async () => {
  const registry = JSON.parse(read('docs', 'env-registry.json'));
  const names = ['TCK_SOURCE_CALENDAR', 'TCK_SOURCE_RELATIONS', 'TCK_SOURCE_VOICENOTES'];
  const pattern = registry.patterns.find((p) => p.prefix === 'TCK_SOURCE_');
  assert.ok(pattern, 'TCK_SOURCE_ 前缀族必须在 env-registry patterns 登记');
  assert.equal(pattern.category, 'feature-flag');
  assert.equal(pattern.default, '0', '代码默认关（=0 与未设置等价）');
  for (const name of names) {
    assert.match(pattern.description, new RegExp(name), '前缀族描述必须写清 ' + name + '（运维按 registry 才开得出来）');
    assert.equal(EXPECTED[name], '1', name + ' 唯一清单内测值已开（2026-12-09 批次2）');
    assert.equal(JSON.parse(read('scripts', 'ops', 'runtime-switches.json')).switches[name], '1');
    // .env.example 保留代码默认关（0），内测由受管清单注入 1（与 TOMORROW_RELATION_EXTRACT 同口径）。
    assert.match(read('.env.example'), new RegExp('^' + name + '=0$', 'm'), '.env.example 必须给出 ' + name + ' 代码默认关');
  }
  // 代码同口径（默认关；=1 才追加，且是 EXTRA 源而非基线 3 源）
  const { sourcesFor, EXTRA_SOURCES } = await import('../../server/tck/sources/index.mjs');
  assert.deepEqual(sourcesFor({}).map((s) => s.name), ['conversation', 'memory', 'task']);
  assert.deepEqual(EXTRA_SOURCES.map((s) => s.name), ['calendar', 'relations', 'voiceNotes']);
  for (const [flag, sourceName] of [
    ['TCK_SOURCE_CALENDAR', 'calendar'], ['TCK_SOURCE_RELATIONS', 'relations'], ['TCK_SOURCE_VOICENOTES', 'voiceNotes'],
  ]) {
    assert.deepEqual(sourcesFor({ [flag]: '1' }).map((s) => s.name), ['conversation', 'memory', 'task', sourceName]);
  }
  const plan = read('docs', 'plan', '内测开关值-20261207.md');
  assert.match(plan, /TCK_SOURCE_CALENDAR/, '运维值表必须写三源开关的开/关方法');
});

// ---- 2026-12-09 批次2（能力开启评估）：受管清单 16→19 键（后与 batch-1 合并为 30 键） ----
// 三个新键都是"代码默认 0、内测受管清单显式开 1"；风险已逐项评估（见交付记录），回滚均为改 0 + 重启：
//   TASK_RETRY_BACKOFF         只改失败重排时机（taskWorker.computeBackoffMs；写类/对账类不重试语义不变）
//   TOMORROW_PROMPT_PREFIX_CACHE 只多发 prompt.cache 观察事件（reply.js；不改请求形状/usage/记账）
//   REAL_OBSERVATION_ENABLED   真实天气/RSS 外呼门禁（lib/sources.js gate；失败显式降级不伪造数据）
test('批次2 新增三键：清单=1、代码默认仍 0、兜底一致、文档可查、开启语义成立', async () => {
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  const ps1 = read('scripts', 'ops', 'runtime-switches.ps1');
  const block = /\$script:RuntimeSwitchBuiltinDefaults = \[ordered\]@\{([\s\S]*?)\n\}/.exec(ps1);
  assert.ok(block, '内置兜底块必须存在');
  assert.match(read('scripts', 'ops', 'runtime-switches.ps1'), /'TASK_RETRY_BACKOFF'/);
  for (const key of ['TASK_RETRY_BACKOFF', 'TOMORROW_PROMPT_PREFIX_CACHE', 'REAL_OBSERVATION_ENABLED']) {
    assert.equal(manifest.switches[key], '1', key + ' 内测清单必须显式开');
    assert.match(block[1], new RegExp("'" + key + "'\\s*=\\s*'1'"), key + ' ps1 兜底值必须与清单一致');
    assert.match(read('.env.example'), new RegExp('^' + key + '=0$', 'm'), key + ' .env.example 必须给代码默认关');
    const registry = JSON.parse(read('docs', 'env-registry.json'));
    const entry = registry.vars.find((v) => v.name === key);
    assert.ok(entry, key + ' 必须已在 env-registry 登记');
    assert.equal(entry.category, 'feature-flag');
    assert.equal(entry.default, '0', key + ' 代码默认关');
  }
  // 文档可查：deployment-flags 写值/回滚；运维值表有批次2 追加节。
  const deployFlags = read('docs', 'deployment-flags.md');
  for (const key of ['TASK_RETRY_BACKOFF', 'TOMORROW_PROMPT_PREFIX_CACHE', 'REAL_OBSERVATION_ENABLED']) {
    assert.match(deployFlags, new RegExp(key), 'deployment-flags 必须写 ' + key);
  }
  assert.match(read('docs', 'plan', '内测开关值-20261207.md'), /批次2/, '运维值表必须有批次2 追加节');

  // 开启语义（代码读口）：
  // 1) TASK_RETRY_BACKOFF：runOne 读 env === '1'（默认关）；纯函数退避序列可验证。
  const { computeBackoffMs } = await import('../../server/tomorrow/taskWorker.js');
  assert.deepEqual([1, 2, 3].map((n) => computeBackoffMs(n, { baseMs: 1000, capMs: 60000, random: () => 1 })), [1000, 2000, 4000]);
  // 2) TOMORROW_PROMPT_PREFIX_CACHE：只读观察——prefix tracker 产出前缀/尾巴计划（不改消息）。
  const { createPromptPrefixTracker } = await import('../../lib/llm.js');
  const tracker = createPromptPrefixTracker();
  tracker.observe([{ role: 'system', content: 's' }, { role: 'user', content: 'u' }]);
  const plan = tracker.observe([{ role: 'system', content: 's' }, { role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }]);
  assert.equal(plan.reused, true);
  // 3) REAL_OBSERVATION_ENABLED：门禁开 = 真实观察能力放行（gate 只看本键；失败是取数层显式降级）。
  const { gate, CAP } = await import('../../server/ports/capability.js');
  assert.equal(gate(CAP.REAL_OBSERVATION, { REAL_OBSERVATION_ENABLED: '1' }).ok, true);
  assert.equal(gate(CAP.REAL_OBSERVATION, {}).ok, false);
});

// ---- INF-06（2026-12-08）：推送观察期（PUSH_JUDGE_DRYRUN）设计意图确认 + 观察期结束开关可运维 ----
// 设计意图（docs/deliveries/2026-12-07-push-judge-dryrun.md）：观察期默认开 = 候选只跑 L1 判断层写影子日志、
// 不 claim 不投递，是 DSH 第 3 周 M1「先影子模式，只记录不推」的既定设计，不是 bug；真推路径原样保留。
// 本次补齐的是"结束开关"：PUSH_JUDGE_DRYRUN 进唯一运行态清单（默认 1），改 0 + 重启即结束观察期。
test('INF-06 观察期结束开关：默认开与代码同口径、显式 0 结束观察期、文档可查', async () => {
  const { pushJudgeDryRunEnabled, PUSH_JUDGE_DRYRUN_ENV } = await import('../../server/tomorrow/readModels/pushJudge.js');
  assert.equal(PUSH_JUDGE_DRYRUN_ENV, 'PUSH_JUDGE_DRYRUN');
  assert.equal(pushJudgeDryRunEnabled({}), true, '未设置 = 观察期（安全侧，宁可不推）');
  assert.equal(pushJudgeDryRunEnabled({ [PUSH_JUDGE_DRYRUN_ENV]: '1' }), true);
  assert.equal(pushJudgeDryRunEnabled({ [PUSH_JUDGE_DRYRUN_ENV]: '0' }), false, '显式 0 = 结束观察期，走原真推路径');
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  assert.equal(manifest.switches.PUSH_JUDGE_DRYRUN, '1', '观察期进行中：唯一清单显式 1（改 0 + 重启 = 结束观察期）');
  assert.match(read('docs', 'deployment-flags.md'), /PUSH_JUDGE_DRYRUN/, 'deployment-flags 必须写观察期结束方法');
  assert.match(read('.env.example'), /^PUSH_JUDGE_DRYRUN=1$/m);
  const plan = read('docs', 'plan', '内测开关值-20261207.md');
  assert.match(plan, /观察期结束/, '运维值表必须有"观察期结束"一节');
  const registry = JSON.parse(read('docs', 'env-registry.json'));
  const entry = registry.vars.find((v) => v.name === 'PUSH_JUDGE_DRYRUN');
  assert.ok(entry && entry.default === '1' && entry.category === 'feature-flag');
  const delivery = read('docs', 'deliveries', '2026-12-07-push-judge-dryrun.md');
  assert.match(delivery, /观察期/, '观察期设计意图交付记录必须在（本测试核对设计而非临时改动）');
});

// ---- KG-01（2026-12-09）：图谱关系抽取开关受管化 ----
// 背景：TOMORROW_RELATION_EXTRACT 是 B3 图谱自动生长的「写」闸（记忆维护同一次调用顺带抽「名字+关系叫法」），
// 此前只靠"人工启动 3803 的父 shell"继承：demo .env.local 没有、唯一清单也没有 → 重启即回退（§3.1 正向验证会静默失败）。
// 本项把它纳入受管清单（内测显式 1），并同步 ps1 兜底 / .env.example / env-registry 描述 / 两张运维部署单；
// 代码判定不动（仍只认 ==='1'，默认关）——"受管"= 每条重启路径都显式注入，而不是把默认值改开。
test('KG-01 图谱关系抽取开关受管：清单=1、兜底一致、代码仍只认 "1"、部署文档可查', () => {
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  assert.equal(manifest.switches.TOMORROW_RELATION_EXTRACT, '1', '内测清单必须显式开（此前靠父进程继承，重启回退）');
  const ps1 = read('scripts', 'ops', 'runtime-switches.ps1');
  assert.match(ps1, /'TOMORROW_RELATION_EXTRACT'/, 'ps1 唯一清单键列表必须含此键');
  const block = /\$script:RuntimeSwitchBuiltinDefaults = \[ordered\]@\{([\s\S]*?)\n\}/.exec(ps1);
  assert.ok(block, '内置兜底块必须存在');
  assert.match(block[1], /'TOMORROW_RELATION_EXTRACT'\s*=\s*'1'/, '兜底值必须与清单一致 =1（清单缺失时同口径）');
  assert.match(read('.env.example'), /^TOMORROW_RELATION_EXTRACT=0$/m, '.env.example 写代码默认关（=0），内测由清单注入 1');

  const registry = JSON.parse(read('docs', 'env-registry.json'));
  const entry = registry.vars.find((v) => v.name === 'TOMORROW_RELATION_EXTRACT');
  assert.ok(entry, 'env-registry 必须登记（单一事实源）');
  assert.equal(entry.category, 'feature-flag');
  assert.equal(entry.default, '0');
  assert.equal(entry.documented, true);
  assert.match(entry.description, /38\/38/, 'registry 描述必须修掉过期测评数字（旧口径 32/32）');
  assert.match(entry.description, /4\/4/, 'registry 描述必须写 1 跳 4/4 vs 基线 0/4');
  assert.match(entry.description, /runtime-switches\.json/, 'registry 描述必须写"部署值由受管清单注入"');

  const deployFlags = read('docs', 'deployment-flags.md');
  assert.match(deployFlags, /TOMORROW_RELATION_EXTRACT/, 'deployment-flags 必须写开关与"关掉会怎样"');
  const plan = read('docs', 'plan', '内测开关值-20261207.md');
  assert.match(plan, /TOMORROW_RELATION_EXTRACT/, '运维值表必须写此键的值/落点/回滚');
  assert.match(plan, /2026-12-09 KG-01/, '运维值表必须有 KG-01 追加节');
  const checklist = read('docs', 'plan', 'TCK-DEPLOY-CHECKLIST-20261207.md');
  assert.match(checklist, /TOMORROW_RELATION_EXTRACT/, '部署单 ⑥ 固化清单必须列此键');
  assert.match(checklist, /34 键/, '部署单键数口径必须与唯一清单一致（34 键）');

  // 代码口径不变：仍只认 === '1'（清单注入 1 = 开；代码默认关；回滚改 0 即停新增边）
  const admission = read('server', 'tomorrow', 'chat', 'admission.js');
  assert.match(admission, /env\.TOMORROW_RELATION_EXTRACT === '1'/, '代码判定必须仍只认 1');
  const budget = read('server', 'tomorrow', 'budget', 'agentTaskBudget.js');
  assert.match(budget, /TOMORROW_RELATION_EXTRACT/, '预算闸必须读同一键');
});

// ---- 2026-12-09 清单受管化（batch-1 ①）：LABEL_PRODUCER_ENABLED 受管 + 可观测 ----
// 背景（盘点报告 coord-未开能力线 U-01）：labelProducer 实现✅ 测评✅（holdout 31/32、v4 三指标全达标），
// 部署单附 C 明确「第 4 步 = 1」，但不在唯一清单、进程 env 缺省 → 按现有部署路径开不出来。本项纳入受管清单（内测=1）。
test('batch-1① LABEL_PRODUCER 受管：清单=1、代码仍只认 "1"、registry/.env.example/部署文档同口径、可观测日志在', () => {
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  assert.equal(manifest.switches.LABEL_PRODUCER_ENABLED, '1', '内测第 4 步：清单显式开（代码默认 0）');
  const ps1 = read('scripts', 'ops', 'runtime-switches.ps1');
  assert.match(ps1, /'LABEL_PRODUCER_ENABLED'/, 'ps1 唯一清单键列表必须含此键');
  assert.match(read('.env.example'), /^LABEL_PRODUCER_ENABLED=0$/m, '.env.example 写代码默认关（=0），内测由受管清单注入 1');

  const registry = JSON.parse(read('docs', 'env-registry.json'));
  const entry = registry.vars.find((v) => v.name === 'LABEL_PRODUCER_ENABLED');
  assert.ok(entry, 'env-registry 必须登记（单一事实源）');
  assert.equal(entry.category, 'feature-flag');
  assert.equal(entry.default, '0');
  assert.equal(entry.documented, true);
  assert.match(entry.description, /受管清单/, 'registry 必须写"部署值由受管清单注入"');
  assert.match(entry.description, /31\/32/, 'registry 必须写 holdout 测评数字（31/32）');

  // 代码口径不变：只认 === '1'（关态与"不设"逐字等价、零模型调用）
  assert.match(read('server', 'tck', 'labelFacts.mjs'), /env\.LABEL_PRODUCER_ENABLED !== '1'/, '胶水只认 === 1');
  assert.match(read('server', 'tomorrow', 'judge', 'classify', 'labelProducer.js'), /env\.LABEL_PRODUCER_ENABLED !== '1'/, 'producer 只认 === 1');

  // 活进程可观测：开关开时每批一行 [tck.labels]（只记数量/耗时，不记素材文本）
  const glue = read('server', 'tck', 'labelFacts.mjs');
  assert.match(glue, /\[tck\.labels\]/, '缺少可观测日志：重启后无法在 view-out.log 证明标签口真生效');
  assert.match(glue, /need: list\.length/, '日志必须记 need/ok/failed 计数');

  const deployFlags = read('docs', 'deployment-flags.md');
  assert.match(deployFlags, /LABEL_PRODUCER_ENABLED/, 'deployment-flags 必须写开关与"关掉会怎样"');
  assert.match(deployFlags, /模型标签成本/, 'deployment-flags 必须写成本/预算口径（旁路不接 runJob/预算）');
  const plan = read('docs', 'plan', '内测开关值-20261207.md');
  assert.match(plan, /### 13\.5 部署清单受管化（batch-1）/, '运维值表必须有 batch-1 追加节（去重后 §13.5）');
  assert.match(read('docs', 'plan', 'TCK-DEPLOY-CHECKLIST-20261207.md'), /LABEL_PRODUCER_ENABLED/, '部署单附 C 必须列 LABEL_PRODUCER（第 4 步）');
});

// ---- 2026-12-09 清单受管化（batch-1 ②）：8 个「清单外线上已开」feature-flag 纳入受管 ----
// 背景（盘点报告 §4.3(a)）：这些键 registry/.env.example 默认 0，但 demo .env.local 写 1、经 start-all 全量注入进程；
// 此前 -Check 只验证 16 键、不覆盖它们 → 部署治理缺口。本项全部纳入受管清单（值 = 现网 1）。
test('batch-1② 8 个现网已开 feature-flag 受管：清单=1、.env.example 默认 0、registry 受管、部署文档可查', () => {
  const MANAGED = ['CARD_SCHEMA_V2', 'FEED_BATCHES', 'REAL_MODEL_ENABLED', 'TOMORROW_AUTHN_ENABLED', 'TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK', 'TOMORROW_AUTHN_ALLOW_HTTP_LAN', 'TOMORROW_ASR_ENABLED', 'TOMORROW_TTS_ENABLED'];
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  const envExample = read('.env.example');
  const registry = JSON.parse(read('docs', 'env-registry.json'));
  const deployFlags = read('docs', 'deployment-flags.md');
  const plan = read('docs', 'plan', '内测开关值-20261207.md');
  for (const key of MANAGED) {
    assert.equal(manifest.switches[key], '1', key + ' 现网=1，受管清单必须同值');
    assert.match(envExample, new RegExp('^' + key + '=0$', 'm'), '.env.example 必须给出 ' + key + ' 代码默认关');
    const entry = registry.vars.find((v) => v.name === key);
    assert.ok(entry, key + ' 必须在 env-registry 登记');
    assert.equal(entry.category, 'feature-flag');
    assert.equal(entry.default, '0');
    assert.match(entry.description, /受管清单/, key + ' registry 描述必须写受管清单');
    assert.match(deployFlags, new RegExp(key), 'deployment-flags 必须列 ' + key);
    assert.match(plan, new RegExp(key), '运维值表必须列 ' + key);
  }
  // 安全放宽：清单 why / 文档 / 测试注释三处写明生产必须覆盖 0
  assert.match(deployFlags, /生产 HTTPS 部署必须覆盖为 0/, 'deployment-flags 必须写安全放宽的生产警告');
  assert.match(manifest.note + '\n' + manifest.why, /生产 HTTPS 部署必须覆盖为 0/, '清单 note/why 必须写生产警告');
});

// ---- 2026-12-09 清单边界：runtime/model 4 键不进清单（文档写明理由与审计路径）----
// 判断口径：清单只固化「部署行为契约」（feature-flag/值键）。runtime 类聊天开关是运行时适配（是否流式/长上下文/
// 规则澄清取决于接入端与链路），model 类 DEEPSEEK_THINKING 与推理档/模型/密钥同组 → 由 .env.local 直配，
// 三条重启路径整文件加载不会回退；需要查值用 read-process-env.py（只读 PEB）。
test('batch-1 清单边界：3 个 runtime 聊天开关 + DEEPSEEK_THINKING 不进清单，文档写明理由与审计路径', () => {
  const EXCLUDED = {
    TOMORROW_CHAT_NATIVE_STREAM: 'runtime',
    TOMORROW_CHAT_LONG_TASK_CONTEXT: 'runtime',
    TOMORROW_CHAT_RULE_CLARIFICATIONS: 'runtime',
    DEEPSEEK_THINKING: 'model',
  };
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  const registry = JSON.parse(read('docs', 'env-registry.json'));
  for (const [key, category] of Object.entries(EXCLUDED)) {
    assert.equal(key in manifest.switches, false, key + ' 不进服务端运行态开关清单（' + category + ' 类）');
    const entry = registry.vars.find((v) => v.name === key);
    assert.ok(entry, key + ' 仍必须在 env-registry 登记（可查）');
    assert.equal(entry.category, category, key + ' registry 类别必须为 ' + category);
  }
  const deployFlags = read('docs', 'deployment-flags.md');
  assert.match(deployFlags, /运行态受管清单边界/, 'deployment-flags 必须有清单边界一节');
  for (const key of Object.keys(EXCLUDED)) assert.match(deployFlags, new RegExp(key), '边界节必须逐个说明 ' + key);
  const plan = read('docs', 'plan', '内测开关值-20261207.md');
  assert.match(plan, /不进清单（4 键，判断结论）/, '运维值表必须写 4 键不进清单的判断');
});

// ---- 2026-12-09 文档键数防漂移：实现 66 键，运维文档必须同步为 66 键 / 全键名 ----
// 背景：清单实现已是 66 键（2026-12-10 全家桶 +3、A1 统一入口 +1），但三份运维文档曾长期写 19/25/30 键（键名也只覆盖旧口径）——
// 运维按文档数键/回滚会错。本用例把「文档键数/键名/完整键值 = 唯一清单」变成门禁：改清单键数/键名/值时，必须同步
//   · docs/deployment-flags.md（含由 JSON 生成的 66 键完整键值块）；
//   · docs/plan/内测开关值-20261207.md（演进链 & 值表）；
//   · docs/plan/TCK-DEPLOY-CHECKLIST-20261207.md（⑥ 标题 & 6.1 固化表 35 行）。
test('文档键数防漂移：三份运维文档 = 66 键，键名/完整键值/6.1 表与唯一清单一致', () => {
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  const entries = Object.entries(manifest.switches);
  const keys = entries.map(([key]) => key);
  const n = keys.length;
  assert.equal(n, 66, '唯一清单当前应为 66 键（键数变化时本用例与三份文档必须一起改）');

  const docs = [
    ['docs', 'deployment-flags.md'],
    ['docs', 'plan', '内测开关值-20261207.md'],
    ['docs', 'plan', 'TCK-DEPLOY-CHECKLIST-20261207.md'],
  ];
  for (const parts of docs) {
    const label = parts.join('/');
    const text = read(...parts);
    assert.match(text, new RegExp(String(n) + ' 键'), label + ' 必须写当前键数「' + n + ' 键」');
    // 旧口径必须清干净：19/25/30 键都曾是对外口径，残留 = 运维按旧键数核对/回滚必错。
    // （历史演进链请写「30→34 键」这类形式，不要把旧数字与「键」直接连写成当前口径。）
    assert.doesNotMatch(text, /(?:19|25|30) 键/, label + ' 不得残留 19/25/30 键旧口径（改 34 键时清干净）');
    for (const key of keys) {
      assert.ok(text.includes(key), label + ' 必须列出清单键 ' + key);
    }
  }

  // deployment-flags：完整键值块必须与清单逐键逐值同序（键序 = switches 定义序）
  const deployFlags = read('docs', 'deployment-flags.md');
  const block = /```text\r?\n([\s\S]*?)```/.exec(deployFlags);
  assert.ok(block, 'deployment-flags 必须包含「受管清单 66 键完整键值」text 代码块');
  const docEntries = block[1].trim().split(/\r?\n/).map((line) => {
    const eq = line.indexOf('=');
    assert.ok(eq > 0, '完整键值块每行必须是 KEY=VALUE：' + line);
    return [line.slice(0, eq), line.slice(eq + 1)];
  });
  assert.deepEqual(docEntries, entries, 'deployment-flags 完整键值清单必须与唯一清单同键同值同序');

  // 部署单 6.1：35 行、序号 1..35 连续、键集合/固化值与清单一致
  const checklist = read('docs', 'plan', 'TCK-DEPLOY-CHECKLIST-20261207.md');
  const section = checklist.split('### 6.1')[1].split('### 6.2')[0];
  assert.ok(section, '部署单必须有 6.1 固化清单节');
  const rows = [...section.matchAll(/^\|\s*(\d+)\s*\|\s*`([A-Z][A-Z0-9_]*)`\s*\|\s*`([^`]*)`/gm)];
  assert.equal(rows.length, n, '部署单 6.1 表必须列全 ' + n + ' 键（当前缺 ' + (n - rows.length) + ' 行）');
  assert.deepEqual(rows.map((m) => Number(m[1])), Array.from({ length: n }, (_, i) => i + 1), '6.1 表序号必须 1..' + n + ' 连续');
  assert.deepEqual(rows.map((m) => m[2]).sort(), [...keys].sort(), '6.1 表键集合必须 = 唯一清单');
  for (const m of rows) {
    assert.equal(m[3], manifest.switches[m[2]], '6.1 表 ' + m[2] + ' 固化值必须 = 清单值');
  }
});

// ---- 2026-12-10 全家桶开关登记（cc 复审 P0；DSH-全局平衡与测试清单 §7「部署开关」⚠ 行）----
// 背景：cc 复审确认 TOMORROW_DS_FILES / TOMORROW_OCR_ENABLED / TOMORROW_SUITE_WEB_TOOLS / TOMORROW_ASR_ENABLED /
// TOMORROW_TTS_ENABLED 五项没进 runtime-switches.json → 部署口径不完整、-Check 不覆盖。
// 实测盘点（2026-12-10）：ASR/TTS 已于 2026-12-09 batch-1 受管（清单第 24/25 键），本批只补三键 → 清单 30 → 33。
// 口径差异（最容易埋坑的点，故用测试锁住）：
//   · DS_FILES / OCR / SUITE_WEB_TOOLS = 「≠'0' 即开」（默认开；有 DEEPSEEK_API_KEY 才真外呼）；
//   · ASR / TTS = 「==='1' 才开」（默认关）。
// 两者在清单里都写 1（内测启用），但 .env.example 必须分别保留代码默认 1 / 0，回滚一律改 0 + 重启。
test('全家桶 5 开关受管：清单=1、ps1 键列表+兜底一致、registry/.env.example 同口径、代码读取开=1/关=0', async () => {
  const FAMILY = [
    'TOMORROW_DS_FILES',
    'TOMORROW_OCR_ENABLED',
    'TOMORROW_SUITE_WEB_TOOLS',
    'TOMORROW_ASR_ENABLED',
    'TOMORROW_TTS_ENABLED',
  ];
  const OPEN_UNLESS_ZERO = ['TOMORROW_DS_FILES', 'TOMORROW_OCR_ENABLED', 'TOMORROW_SUITE_WEB_TOOLS'];
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  const ps1 = read('scripts', 'ops', 'runtime-switches.ps1');
  const block = /\$script:RuntimeSwitchBuiltinDefaults = \[ordered\]@\{([\s\S]*?)\n\}/.exec(ps1);
  assert.ok(block, '内置兜底块必须存在');
  const registry = JSON.parse(read('docs', 'env-registry.json'));
  const envExample = read('.env.example');
  const deployFlags = read('docs', 'deployment-flags.md');
  const plan = read('docs', 'plan', '内测开关值-20261207.md');
  const checklist = read('docs', 'plan', 'TCK-DEPLOY-CHECKLIST-20261207.md');

  for (const key of FAMILY) {
    assert.equal(manifest.switches[key], '1', key + ' 内测受管清单值必须 = 1');
    assert.equal(EXPECTED[key], '1', key + ' EXPECTED 必须与清单一致（改值 = 清单 + 本测试 + 文档三处一起改）');
    assert.match(ps1, new RegExp("'" + key + "'"), key + ' 必须在 ps1 唯一清单键列表内');
    assert.match(block[1], new RegExp("'" + key + "'\\s*=\\s*'1'"), key + ' ps1 内置兜底值必须与清单一致 =1');
    const entry = registry.vars.find((v) => v.name === key);
    assert.ok(entry, key + ' 必须在 env-registry 登记（单一事实源）');
    assert.equal(entry.category, 'feature-flag', key + ' registry 类别必须 feature-flag');
    assert.equal(entry.documented, true, key + ' registry documented 必须 true');
    assert.match(deployFlags, new RegExp(key), 'deployment-flags 必须写 ' + key + ' 的开关与"关掉会怎样"');
    assert.match(plan, new RegExp(key), '内测开关值文档必须写 ' + key + ' 的值/回滚');
    assert.match(checklist, new RegExp(key), '部署单 6.1 固化表必须列 ' + key);
  }

  // 代码默认值口径：官方三能力默认开（.env.example=1），语音两键默认关（=0）。清单值 1 不改变代码默认。
  for (const key of OPEN_UNLESS_ZERO) {
    assert.match(envExample, new RegExp('^' + key + '=1$', 'm'), '.env.example 必须给出 ' + key + ' 代码默认开（≠0 即开）');
  }
  for (const key of ['TOMORROW_ASR_ENABLED', 'TOMORROW_TTS_ENABLED']) {
    assert.match(envExample, new RegExp('^' + key + '=0$', 'm'), '.env.example 必须给出 ' + key + ' 代码默认关（===1 才开）');
  }

  // 读取口径：清单注入 1 = 开、注入 0 = 关（防"清单写 1 但代码读不认"的假开）。
  const { filesEnabled } = await import('../../server/tomorrow/memory/dsFiles.js');
  const { ocrEnabled } = await import('../../server/tomorrow/memory/ocr.js');
  const { suiteToolsEnabled } = await import('../../server/tomorrow/chat/suiteIntent.js');
  const { createVoiceCapability } = await import('../../server/tomorrow/judge/voiceCapability.js');
  const keyed = { DEEPSEEK_API_KEY: 'sk-family-switch-test' };
  assert.equal(filesEnabled({ ...keyed, TOMORROW_DS_FILES: '1' }), true, 'DS_FILES=1 必须走官方文件解析');
  assert.equal(filesEnabled({ ...keyed, TOMORROW_DS_FILES: '0' }), false, 'DS_FILES=0 必须回本地解析');
  assert.equal(ocrEnabled({ ...keyed, TOMORROW_OCR_ENABLED: '1' }), true, 'OCR=1 必须走官方 OCR');
  assert.equal(ocrEnabled({ ...keyed, TOMORROW_OCR_ENABLED: '0' }), false, 'OCR=0 必须关（图片回显式不支持）');
  assert.equal(suiteToolsEnabled({ TOMORROW_SUITE_WEB_TOOLS: '1' }), true, 'SUITE_WEB_TOOLS=1 必须允许官方工具轮次');
  assert.equal(suiteToolsEnabled({ TOMORROW_SUITE_WEB_TOOLS: '0' }), false, 'SUITE_WEB_TOOLS=0 必须回旧聊天/后台派活路径');
  const provider = async () => ({ ok: true });
  assert.equal(createVoiceCapability('asr', { TOMORROW_ASR_ENABLED: '1' }, { provider }).unavailable(), null, 'ASR=1 必须可用');
  assert.equal(createVoiceCapability('asr', { TOMORROW_ASR_ENABLED: '0' }, { provider }).unavailable(), 'voice.disabled');
  assert.equal(createVoiceCapability('tts', { TOMORROW_TTS_ENABLED: '1' }, { provider }).unavailable(), null, 'TTS=1 必须可用');
  assert.equal(createVoiceCapability('tts', { TOMORROW_TTS_ENABLED: '0' }, { provider }).unavailable(), 'voice.disabled');

  // 「注入一致」在源码层可证：解析/校验都只遍历同一份 $script:RuntimeSwitchKeys，注入遍历解析结果（同源），
  // 因此「清单键集合 = 注入键集合 = -Check 逐键核对集合」，不会出现"清单有、注入无"或反之。
  const functionBody = (name) => {
    const start = ps1.indexOf('function ' + name);
    if (start < 0) return '';
    const next = ps1.indexOf('\nfunction ', start + 10);
    return ps1.slice(start, next < 0 ? ps1.length : next);
  };
  for (const name of ['Get-RuntimeSwitchDefaults', 'Resolve-RuntimeSwitches', 'Test-RuntimeSwitchesEffective']) {
    assert.match(functionBody(name), /\$script:RuntimeSwitchKeys/, name + ' 必须只遍历唯一键列表（漏一个键 = 该键重启即回退/漏审计）');
  }
  assert.match(functionBody('Set-RuntimeSwitchProcessEnv'), /\$Resolution\.Switches\.Keys/, '注入必须遍历解析结果（与清单同源）');
  assert.match(functionBody('Resolve-RuntimeSwitches'), /foreach \(\$k in \$script:RuntimeSwitchKeys\)/, '解析必须按唯一键列表逐键产出');

  // 文档防漂移：本批必须在三份运维文档各有可查落点（键数/6.1 表由上方用例全量锁）
  assert.match(deployFlags, /全家桶部署开关（2026-12-10）/, 'deployment-flags 必须有全家桶一节');
  assert.match(plan, /## 14\. 2026-12-10 追加：DeepSeek 全家桶 5 开关/, '内测开关值必须有 §14 全家桶追加节');
  assert.match(checklist, /全家桶/, '部署单 ⑥ 必须写全家桶 5 开关的来源');
});

// ---- 2026-12-10 A1（DSH 多 Agent 任务卡 A 线）：底座第一期统一入口开关受管 ----
// 背景：底座第一期（统一入口 invoke）+ 第二期（运行账）已合 master，开关 TOMORROW_RUNTIME_V1 代码默认关。
// A1 要求：登记进受管清单（34→66 键）、内测开（清单=1）、生产先关（代码默认 0，生产部署显式覆盖 0）、-Check PASS。
// 本用例把「登记/值/默认/生产口径/回滚」锁死，防止后续把内测 1 当成生产默认。
test('A1 统一入口开关受管：清单=1、ps1 键列表+兜底一致、代码仍只认 "1"、生产先关、文档可查', async () => {
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  const ps1 = read('scripts', 'ops', 'runtime-switches.ps1');
  const registry = JSON.parse(read('docs', 'env-registry.json'));
  const deployFlags = read('docs', 'deployment-flags.md');
  const plan = read('docs', 'plan', '内测开关值-20261207.md');
  const checklist = read('docs', 'plan', 'TCK-DEPLOY-CHECKLIST-20261207.md');
  const envExample = read('.env.example');

  assert.equal(manifest.switches.TOMORROW_RUNTIME_V1, '1', '内测受管清单必须显式开 1');
  assert.equal(EXPECTED.TOMORROW_RUNTIME_V1, '1', 'EXPECTED 必须与清单一致（改值 = 清单 + 本测试 + 文档三处一起改）');
  assert.match(ps1, /'TOMORROW_RUNTIME_V1'/, 'ps1 唯一清单键列表必须含此键');
  const block = /\$script:RuntimeSwitchBuiltinDefaults = \[ordered\]@\{([\s\S]*?)\n\}/.exec(ps1);
  assert.ok(block, '内置兜底块必须存在');
  assert.match(block[1], /'TOMORROW_RUNTIME_V1'\s*=\s*'1'/, 'ps1 兜底值必须与清单一致 =1（清单缺失时同口径）');
  assert.match(read('docs', 'deployment-flags.md'), /TOMORROW_RUNTIME_V1/, 'deployment-flags 必须写此开关');

  // 代码默认关：只认 === '1'（内测 1 才走统一入口；生产先关 = 不设/0 走旧路径，行为逐字不变）
  const registrySource = read('server', 'tomorrow', 'runtime', 'registry.js');
  assert.match(registrySource, /export function runtimeV1Enabled\(env = process\.env\) \{ return env\.TOMORROW_RUNTIME_V1 === '1'; \}/,
    '统一入口总闸必须仍只认 === 1（代码默认关，回滚=改 0+重启）');
  assert.match(envExample, /^TOMORROW_RUNTIME_V1=0$/m, '.env.example 必须写代码默认关（0）；内测由受管清单注入 1');
  assert.match(envExample, /生产先关/, '.env.example 必须写明生产先关的部署口径');

  // env-registry 单一事实源：默认 0、feature-flag、documented（A1 不新增重复条目）
  const entry = registry.vars.find((v) => v.name === 'TOMORROW_RUNTIME_V1');
  assert.ok(entry, 'env-registry 必须已登记（单一事实源）');
  assert.equal(entry.category, 'feature-flag');
  assert.equal(entry.default, '0', 'registry 写代码默认关');
  assert.equal(entry.documented, true);

  // 三份运维文档可查：清单值=内测开、生产先关、回滚=改 0+重启
  assert.match(deployFlags, /底座统一入口开关（2026-12-10 A1）/, 'deployment-flags 必须有 A1 专节');
  assert.match(deployFlags, /生产先关/, 'deployment-flags 必须写"生产先关"');
  assert.match(plan, /## 15\. 2026-12-10 追加：底座统一入口开关（A1，`TOMORROW_RUNTIME_V1`）/, '内测开关值必须有 §15 A1 追加节');
  assert.match(plan, /生产先关/, '内测开关值必须写"生产先关"');
  assert.match(checklist, /TOMORROW_RUNTIME_V1/, '部署单 6.1 固化表必须列此键');
});
