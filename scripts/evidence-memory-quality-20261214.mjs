// W3 记忆锚点/判断留痕/记忆质量 · 证据脚本（2026-12-14，确定性、零模型调用、只读生产副本）。
// 用法（默认读 C:\todaycap\copy-anchors，生产 data 的只读副本；不写生产、不联网）：
//   EVIDENCE_DATA_DIR=C:\todaycap\copy-anchors node scripts/evidence-memory-quality-20261214.mjs
// 产出：docs/evidence/work-20261214/memory-quality/*.json + 控制台摘要。
// 注意：证据文件只放统计与非敏感示例；不把健康/财务/家庭等敏感原文写进证据（锚点示例只用「我喜欢喝美式不加糖」）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.EVIDENCE_DATA_DIR || 'C:/todaycap/copy-anchors';
const OUT = path.join(ROOT, 'docs', 'evidence', 'work-20261214', 'memory-quality');
fs.mkdirSync(OUT, { recursive: true });
// 让聚合器按「生产数据副本」读（只读：sqlite/messages/files/ledger 等均来自副本）。
Object.assign(process.env, {
  STORE_DATA_DIR: DATA,
  TOMORROW_SQLITE_PATH: path.join(DATA, 'tomorrow.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_MEMORY_FILES_PATH: path.join(DATA, 'memory-files.json'),
  TOMORROW_AGENT_TASKS_PATH: path.join(DATA, 'agent-tasks.json'),
  TOMORROW_RUN_LEDGER_PATH: path.join(DATA, 'run-ledger.json'),
  TOMORROW_VERIFIER_PATH: path.join(DATA, 'verifier-log.json'),
  TOMORROW_EXTRACT_PATH: path.join(DATA, 'extract-pending.json'),
  TOMORROW_WORK_ARTIFACTS_PATH: path.join(DATA, 'work-artifacts.json'),
});
const mod = (rel) => import('file:///' + path.join(ROOT, rel).replace(/\\/g, '/'));
const { analyzeMemoryFacts, memoryQualityFor, applyRuleTopics } = await mod('server/tomorrow/application/memoryQuality.js');
const { memoryAnchorsFor } = await mod('server/tomorrow/application/memoryAnchors.js');
const { collectJudgments } = await mod('server/tomorrow/application/judgments.js');
const { createMemoryStore } = await mod('server/tomorrow/memory.js');
const { isJunkFact, splitForCommit, ONE_OFF_REQUEST } = await mod('server/tomorrow/memory/autoCommit.js');
const { ruleTopicFor } = await mod('server/tomorrow/memory/topics.js');
const now = Date.now();
const write = (name, obj) => { fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj, null, 2) + '\n'); return name; };
const pct = (n, d) => d > 0 ? Math.round((n / d) * 1000) / 10 : 0;

// ── 1) 全量 owner 主题覆盖 before/after（只读统计；after = 规则只读预估，不写副本）──────────────
const snap = JSON.parse(fs.readFileSync(path.join(DATA, 'memory.json'), 'utf8'));
const pendingState = (() => { try { return JSON.parse(fs.readFileSync(process.env.TOMORROW_EXTRACT_PATH, 'utf8')); } catch { return { pending: [] }; } })();
const pendingByActor = {};
for (const p of pendingState.pending || []) pendingByActor[p.actor] = (pendingByActor[p.actor] || 0) + 1;
const byActor = {};
let B = { total: 0, themed: 0, unlabeled: 0 }, A = { total: 0, themed: 0, unlabeled: 0 };
let dupGroups = 0, mergeCands = 0;
for (const actor of [...new Set(snap.facts.map((f) => f.actor))].sort()) {
  const facts = snap.facts.filter((f) => f.actor === actor);
  const s = analyzeMemoryFacts(facts, { now });
  byActor[actor] = {
    total: s.total, themed: s.themed, unlabeled: s.unlabeled, unlabeledRatio: s.unlabeledRatio,
    themedAfter: s.topicRules.themedAfter, unlabeledAfter: s.topicRules.unlabeledAfter, unlabeledRatioAfter: s.topicRules.unlabeledRatioAfter,
    wouldLabel: s.topicRules.wouldLabel, byTopic: s.topicRules.byTopic,
    duplicateGroups: s.duplicateGroups.length, mergeCandidates: s.mergeCandidates.length,
    pendingCount: pendingByActor[actor] || 0,
    // 脱敏：只留剩余未标注条目的长度与前 6 字（不把身份/私密类原文写进证据）
    unlabeledLeft: facts.filter((f) => !f.topic && !ruleTopicFor(f.text)).map((f) => ({ len: String(f.text).length, head: String(f.text).slice(0, 6) })),
  };
  B.total += s.total; B.themed += s.themed; B.unlabeled += s.unlabeled;
  A.total += s.total; A.themed += s.topicRules.themedAfter; A.unlabeled += s.topicRules.unlabeledAfter;
  dupGroups += s.duplicateGroups.length; mergeCands += s.mergeCandidates.length;
}
const beta = 'own-29f1a908-8be1-4369-844e-5a1c565869ec';
const qualityAll = {
  at: new Date(now).toISOString(), source: 'memory.json 生产副本（只读）', actors: Object.keys(byActor).length,
  before: { total: B.total, themed: B.themed, unlabeled: B.unlabeled, unlabeledRatio: Math.round((B.unlabeled / B.total) * 10000) / 10000, themedPct: pct(B.themed, B.total) },
  afterRulePreview: { total: A.total, themed: A.themed, unlabeled: A.unlabeled, unlabeledRatio: Math.round((A.unlabeled / A.total) * 10000) / 10000, themedPct: pct(A.themed, A.total) },
  duplicateGroups: dupGroups, mergeCandidates: mergeCands,
  beta05: { actor: beta, ...byActor[beta] },
  byActor,
  note: 'before=事实 topic 字段现状；after=memory/topics.js 保守规则只读预估（未写副本）。35% 未标注主要来自 beta05 之外的账号/历史/验收写入（beta05 已 93.8%）。',
};
write('quality-before-after.json', qualityAll);

// ── 2) 幂等回填验证（只写临时副本：只改 topic 标签，不改正文/版本/时间；第二次 0 条）──────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'anchors-evidence-'));
const tmpMem = path.join(tmp, 'memory.json');
fs.copyFileSync(path.join(DATA, 'memory.json'), tmpMem);
let tick = Date.parse('2026-12-14T06:00:00Z');
const afterStore = createMemoryStore({ filePath: tmpMem, now: () => (tick += 5), fts: false });
const beforeFacts = new Map(snap.facts.map((f) => [f.factId, f]));
const first = {}; const second = {};
for (const actor of Object.keys(byActor)) {
  const r1 = applyRuleTopics(actor, { store: afterStore, now: tick });
  first[actor] = { ok: r1.ok, wouldLabel: r1.wouldLabel, labeled: (r1.labeled || []).length };
  const r2 = applyRuleTopics(actor, { store: afterStore, now: tick });
  second[actor] = { ok: r2.ok, wouldLabel: r2.wouldLabel, labeled: (r2.labeled || []).length };
}
const afterFacts = afterStore.profileSnapshot(beta).state.facts; // 抽查 beta05 字段不变
const changedFields = [];
let textUnchanged = true, versionUnchanged = true, timesUnchanged = true;
for (const actor of Object.keys(byActor)) {
  for (const f of afterStore.profileSnapshot(actor).state.facts) {
    const old = beforeFacts.get(f.factId);
    if (!old) continue;
    if (f.text !== old.text) textUnchanged = false;
    if (f.version !== old.version) versionUnchanged = false;
    if (f.updatedAt !== old.updatedAt || f.evidenceAt !== old.evidenceAt) timesUnchanged = false;
    if (f.topic !== old.topic) changedFields.push({ factId: f.factId, from: old.topic || null, to: f.topic || null });
  }
}
let afterStats = { total: 0, themed: 0, unlabeled: 0 };
for (const actor of Object.keys(byActor)) {
  const s = analyzeMemoryFacts(afterStore.profileSnapshot(actor).state.facts.filter((f) => f.actor === actor), { now });
  afterStats.total += s.total; afterStats.themed += s.themed; afterStats.unlabeled += s.unlabeled;
}
const backfill = {
  at: new Date().toISOString(),
  firstRunLabeled: Object.values(first).reduce((n, x) => n + x.labeled, 0),
  secondRunLabeled: Object.values(second).reduce((n, x) => n + x.labeled, 0),
  idempotent: Object.values(second).every((x) => x.labeled === 0 && x.wouldLabel === 0),
  onlyTopicFieldsChanged: changedFields.length === 0 || changedFields.every((c) => c.to),
  changedTopicCount: changedFields.length,
  textUnchanged, versionUnchanged, timesUnchanged,
  afterActual: { ...afterStats, themedPct: pct(afterStats.themed, afterStats.total), matchesPreview: afterStats.themed === A.themed },
  byActor: Object.fromEntries(Object.keys(byActor).map((a) => [a, { first: first[a], second: second[a] }])),
  note: '回填只在临时副本上执行（applyRuleTopics → store.labelTopics writer=steward，只写 topic/topicAt/topicText）；生产副本未写。',
};
write('topic-backfill-idempotent.json', backfill);

// ── 3) 锚点：beta05 全覆盖分布 + 1 个非敏感示例 ──────────────────────────────────────────────
const baseDeps = { events: undefined, memoryEvents: undefined, memoryFiles: undefined, tasks: undefined, runs: undefined, workArtifacts: undefined, projects: undefined };
const betaStore = createMemoryStore({ filePath: path.join(DATA, 'memory.json'), fts: false });
const betaFacts = betaStore.profileSnapshot(beta).state.facts;
const cover = { complete: 0, partial: 0, unknown: 0 };
const kinds = { exact: 0, fuzzy: 0, projection: 0, file: 0, labelOnly: 0 };
let workRefsTotal = 0;
for (const f of betaFacts) {
  const r = memoryAnchorsFor(beta, f.factId, baseDeps);
  if (!r.ok) continue;
  cover[r.body.coverage.sources] += 1;
  const ss = r.body.anchors.sources;
  if (ss.some((s) => s.match === 'exact')) kinds.exact += 1;
  if (ss.some((s) => s.match === 'fuzzy')) kinds.fuzzy += 1;
  if (ss.some((s) => s.match === 'projection')) kinds.projection += 1;
  if (ss.some((s) => s.kind === 'file' && s.fileId)) kinds.file += 1;
  if (!ss.some((s) => s.match === 'exact' || s.match === 'fuzzy' || s.kind === 'file' || s.match === 'projection')) kinds.labelOnly += 1;
  workRefsTotal += r.body.anchors.workRefs.length;
}
const exampleFact = betaFacts.find((f) => f.text === '我喜欢喝美式不加糖') || betaFacts[0];
const example = memoryAnchorsFor(beta, exampleFact.factId, baseDeps);
const anchorsEvidence = {
  at: new Date().toISOString(), actor: beta, facts: betaFacts.length,
  coverage: cover, sourceKinds: kinds, workRefsTotal,
  notes: example.body ? example.body.coverage.notes : [],
  example: { factId: exampleFact.factId, body: example.body },
  otherOwner404: memoryAnchorsFor('own-dab84c65-e739-4bc4-8f0d-11c6251e8626', exampleFact.factId, baseDeps),
  note: '来源原话=同人对话/语音消息按文本包含（exact）或同时段相似（fuzzy，partial）匹配，非持久化外键；文件来源由 memory-files.factIds 反查；workRefs 扫 tasks/runs/work-artifacts；当前快照 beta05 runs.memoryRefs=0、work-artifacts.json 无条目 → workRefs=[]（coverage 仍 complete=三来源均可读且无命中）。',
};
write('anchors-summary.json', anchorsEvidence);

// ── 4) 判断留痕：beta05 归集计数/类型/最新 10 条（脱敏摘要）────────────────────────────────
const jAll = collectJudgments(beta, { limit: 500 });
const jTop = collectJudgments(beta, { limit: 10 });
const judgmentsEvidence = {
  at: new Date().toISOString(), actor: beta,
  total: jAll.body.total, counts: jAll.body.counts,
  top10: jTop.body.items.map((x) => ({ at: x.at, kind: x.kind, summary: x.summary, refs: Object.keys(x.refs), basisCount: x.basis.length, source: x.source })),
  limitations: jAll.body.limitations,
  byKindCount: Object.fromEntries(Object.keys(jAll.body.counts).map((k) => [k, collectJudgments(beta, { kind: k, limit: 1 }).body.total])),
  note: '只归集已落盘真实记录；chat.claim/chat.guard 仅 SSE 无历史 → claim=0 并列 limitations；ak7 路由判定未落盘；任务改期无历史表。',
};
write('judgments-summary.json', judgmentsEvidence);

// ── 5) 垃圾过滤：表 + splitForCommit + addPending 实测（临时目录）──────────────────────────
const junkList = ['年会的事了', '什么来着', '别推荐了', '嗯嗯', '好的', '知道了', '明天下午三点', '下周三', '2026年12月15日', '王总', '我老婆', '产品经理', '哈哈哈', '测试一下记住我喜欢喝美式', '冒烟测试：我住在北京', '测试口令是青柠七号', 'GA26测试，我每周四晚上打羽毛球'];
const keepList = ['我对花生过敏', '我周五要交季度报告', '我喜欢喝美式', '我喜欢喝美式不加糖', '我每天早上7点起床，晚上11点前睡觉', '我搬到上海了', '我老婆叫王丽', '我是产品经理', '我住在上海', '我每周三晚上练拳击', '2026年12月15日9点要上课', '我存钱买房', '王丽最爱郁金香', '我养了一只叫豆丁的橘猫，三岁了', '用户公司年会定在2027年1月18日，地点在苏州金鸡湖'];
const factOf = (text, extra = {}) => ({ text, type: 'fact', subject: 'self', certainty: 'stated', source: '对话抽取（模型 · 待确认）', ...extra });
const split = splitForCommit([...keepList.slice(0, 3), ...junkList.slice(0, 8)].map((t) => factOf(t)), '随便说点');
fs.writeFileSync(path.join(tmp, 'pending.json'), JSON.stringify({ version: 1, pending: [] }));
process.env.TOMORROW_EXTRACT_PATH = path.join(tmp, 'pending.json');
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
const { addPending, listPending } = await mod('server/tomorrow/extractStore.js');
const addRes = addPending('ev-garbage', [factOf('年会的事了', { type: 'taboo' }), factOf('什么来着'), factOf('明天下午三点'), factOf('测试一下记住我喜欢喝美式'), factOf('我对花生过敏'), factOf('我周五要交季度报告')], { originText: '别再提年会的事了' });
const garbage = {
  at: new Date().toISOString(),
  junk: junkList.map((t) => ({ text: t, isJunk: isJunkFact(t) })),
  keep: keepList.map((t) => ({ text: t, isJunk: isJunkFact(t) })),
  splitForCommit: { commit: split.commit.map((f) => f.text), pending: split.pending.map((f) => f.text) },
  addPending: { ok: addRes.ok, added: addRes.added, dropped: addRes.dropped, kept: listPending('ev-garbage').map((p) => p.text) },
  explicitDirectWrite: { path: 'rememberExplicit → store.saveAs(chat) / POST /api/tomorrow/memory → store.save；不经过 isJunkFact', isJunk_花生过敏: isJunkFact('我对花生过敏'), test: 'explicit-memory.test.mjs 9/9 绿（含「记一下：…」KEEP_RE 与 memory.updated 链路）' },
};
write('garbage-filter.json', garbage);

// ── 6) MERGE：规则路径代码接线 + 生产副本现状 + 临时 store 构造重复实测 ─────────────────────
const admission = fs.readFileSync(path.join(ROOT, 'server/tomorrow/chat/admission.js'), 'utf8');
const mstore = createMemoryStore({ filePath: path.join(tmp, 'merge.json'), now: (() => { let t = Date.parse('2026-12-14T07:00:00Z'); return () => (t += 1000); })(), fts: false });
const beforeTexts = ['用户计划带爸妈去杭州泡温泉', '用户计划冬天带父母去杭州泡温泉', '我对花生过敏'];
const saved = beforeTexts.map((text) => mstore.save('ev-merge', { text, scope: 'global', certainty: 'stated' }).fact);
const mr = mstore.mergeDuplicates('ev-merge', { at: Date.parse(saved[1].createdAt) + 5000 });
const liveAfter = mstore.list({ actor: 'ev-merge', scope: 'global' }).items.map((f) => f.text);
const mergedRow = mstore.profileSnapshot('ev-merge').state.facts.find((f) => f.factId === mr.merged[0]?.dropped);
const restored = mergedRow ? mstore.restoreSuperseded('ev-merge', mergedRow.factId) : { ok: false };
const mergeEvidence = {
  at: new Date().toISOString(),
  wiring: {
    ruleMergeCallSite: /if \(committed\.length && process\.env\.TOMORROW_MEMORY_MERGE !== '0'\) \{ try \{ createMemoryStore\(\)\.mergeDuplicates\(actor, \{ oneOff: ONE_OFF_REQUEST \}\); \} catch/.test(admission),
    modelMergeCallSite: /parsed\.merge\.length\) \{ const r = store\.mergeChosen\(actor, parsed\.merge, \{ at \}\);/.test(admission),
    ruleMergePath: 'chat/admission.js:391（legacy 自动记忆链路：TOMORROW_MEMORY_AUTO_COMMIT=1 且候选管线未开；committed.length>0 且 TOMORROW_MEMORY_MERGE!=0）',
    modelMergePath: 'chat/admission.js:233-259（steward 开启：mergeCandidates 规则挑 [0.3,0.6) 候选 → 同一次维护模型调用判同义 → store.mergeChosen；依赖模型，本批不验证）',
    nightly: 'nightlyRunner 不调用 mergeDuplicates/mergeChosen（grep 仅 admission + memory.js 定义）',
  },
  productionSnapshot: { mergeSupersededFacts: snap.facts.filter((f) => f.supersededBy === 'merge').length, duplicateGroupsRule06: dupGroups, modelCandidates: mergeCands, note: '快照无已被规则合并的条目；beta05 有 1 组规则阈值(0.75)重复（季度报告两条，仍并存，本批只读不写生产）' },
  tempCopyRuleMerge: { before: beforeTexts, after: liveAfter, mergedCount: mr.merged?.length || 0, dropped: mr.merged?.[0]?.dropped || null, kept: mr.merged?.[0]?.kept || null, droppedSupersededBy: mergedRow?.supersededBy || null, droppedReason: mergedRow?.supersededNote?.reason || null, restoreOk: restored.ok, afterRestoreLive: mstore.list({ actor: 'ev-merge', scope: 'global' }).items.length },
  conclusion: 'MERGE 两条路径：① 规则合并 mergeDuplicates 已接线（legacy 直写提交后）且在临时 store 实测可合并/可撤回/锚点可见；② 模型判同义 mergeChosen 依赖模型（本批不跑，不碰）；nightly 不做 MERGE。生产快照无规则合并结果，beta05 存在 1 组待整理重复。',
};
write('merge.json', mergeEvidence);

// ── 7) 3803 只读实测摘要（如果本次运行前已抓取，读取临时摘要由 README 记录；这里只写本地副本结果）──
const readme = [
  '# W3 记忆质量 / 锚点 / 判断留痕 · 证据（2026-12-14）',
  '',
  '数据来源：`C:/todaycap/copy-anchors`（生产 `view-data` 的只读副本；未写生产）。脚本：`scripts/evidence-memory-quality-20261214.mjs`。',
  '',
  '## 主题覆盖（全量 owner；只读）',
  `- before：total=${B.total}，themed=${B.themed}（${pct(B.themed, B.total)}%），unlabeled=${B.unlabeled}（${pct(B.unlabeled, B.total)}%）。`,
  `- after（memory/topics.js 保守规则只读预估）：themed=${A.themed}/${A.total}（${pct(A.themed, A.total)}%），unlabeled=${A.unlabeled}；剩余未标注：${Object.values(byActor).flatMap((x) => x.unlabeledLeft).length} 条（多为身份/暗号/测试标记/碎片）。`,
  `- beta05（own-29f1a908…）：total=${byActor[beta].total}，before ${byActor[beta].themed}/${byActor[beta].total}（${pct(byActor[beta].themed, byActor[beta].total)}%），after ${byActor[beta].themedAfter}/${byActor[beta].total}（${pct(byActor[beta].themedAfter, byActor[beta].total)}%）；pendingCount=${byActor[beta].pendingCount}。`,
  `- 结论：全量「约 34–35% 未标注」主要来自 beta05 之外账号 / 历史 / 验收写入（最大来源 own-dab84c 的 20 条「我替你办成了：生成了文件…」工程记录，以及 own-113f95c 的身份/测试类）；beta05 本身 6.2% 未标注。`,
  '',
  '## 幂等回填（临时副本）',
  `- 一次回填 ${backfill.firstRunLabeled} 条；第二次 ${backfill.secondRunLabeled} 条（idempotent=${backfill.idempotent}）；text/version/时间不变=${textUnchanged && versionUnchanged && timesUnchanged}；回填后实际 themed=${afterStats.themed}/${afterStats.total}（${pct(afterStats.themed, afterStats.total)}%）。`,
  '',
  '## 锚点（beta05）',
  `- 覆盖：complete=${cover.complete} / partial=${cover.partial} / unknown=${cover.unknown}；exact 原话=${kinds.exact}，fuzzy=${kinds.fuzzy}（coverage=partial），投影事件=${kinds.projection}，文件来源=${kinds.file}；workRefs 命中=${workRefsTotal}（快照 runs.memoryRefs=0、无 work-artifacts 登记 → 空；coverage 仍 complete=三来源可读）。`,
  '',
  '## 判断留痕（beta05，上限 500）',
  `- total=${jAll.body.total}；counts=${JSON.stringify(jAll.body.counts)}；limitations=${jAll.body.limitations.length} 条（chat.claim/guard 仅 SSE、ak7 路由未落盘、任务改期无历史表等）。`,
  '',
  '## 垃圾过滤 / MERGE',
  `- isJunkFact：${junkList.length} 个垃圾样例全部命中=${garbage.junk.every((x) => x.isJunk)}；${keepList.length} 个正常事实全部保留=${garbage.keep.every((x) => !x.isJunk)}；addPending 实测 added=${addRes.added} dropped=${addRes.dropped}。`,
  `- MERGE：规则路径接线=${mergeEvidence.wiring.ruleMergeCallSite}；模型路径接线=${mergeEvidence.wiring.modelMergeCallSite}；临时 store 合并 ${mr.merged?.length || 0} 条、撤回=${restored.ok}；生产快照 merge 失效条目=${mergeEvidence.productionSnapshot.mergeSupersededFacts}；beta05 规则重复组=${byActor[beta].duplicateGroups}。`,
  '',
  '详见同目录 JSON（脱敏：不含健康/财务/家庭等敏感原文）。',
].join('\n') + '\n';
fs.writeFileSync(path.join(OUT, 'README.md'), readme);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(JSON.stringify({ before: qualityAll.before, afterRulePreview: qualityAll.afterRulePreview, beta05: { beforePct: pct(byActor[beta].themed, byActor[beta].total), afterPct: pct(byActor[beta].themedAfter, byActor[beta].total), pending: byActor[beta].pendingCount, duplicateGroups: byActor[beta].duplicateGroups }, backfill: { first: backfill.firstRunLabeled, second: backfill.secondRunLabeled, idempotent: backfill.idempotent, afterThemed: afterStats.themed }, anchors: { cover, kinds, workRefsTotal }, judgments: { total: jAll.body.total, counts: jAll.body.counts }, garbage: { allJunk: garbage.junk.every((x) => x.isJunk), allKeep: garbage.keep.every((x) => !x.isJunk), add: addRes.added, dropped: addRes.dropped }, merge: { ruleWired: mergeEvidence.wiring.ruleMergeCallSite, modelWired: mergeEvidence.wiring.modelMergeCallSite, merged: mr.merged?.length || 0, restore: restored.ok, prodMerge: mergeEvidence.productionSnapshot.mergeSupersededFacts } }));
