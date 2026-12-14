// R7 P1-A A3 活材料 · 探针脚本（只读、零网络、不写库）
// 运行：node docs/evidence/today-align-r7-20261214/a3/probe.mjs
// 输出：probe-result.json（同目录）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');
process.env.REAL_MODEL_ENABLED = '0';
const imp = (rel) => import(new URL('file:///' + path.join(ROOT, rel).replace(/\\/g, '/')).href);
const router = await imp('server/tomorrow/intentRouter.js');
const pipeline = await imp('server/tomorrow/generate/workPipeline.js');
const reply = await imp('server/tomorrow/chat/reply.js');

// A1 audit materials_quality 探针（10 条；全部必须 null）
const probes = [
  '做一份客户提案', '写本周周报', '做个方案', '评审一下这个方案', '复盘一下这周', '做一个可视化页',
  '把今天的安排做成可视化页', '生成一份客户提案文档', '给客户提案生成一份提案文档', '给我做一份周报',
];
const specHits = probes.map((text) => ({ text, spec: router.workArtifactSpec(text) }));
const explicit = [
  '用提案模板生成一份提案文档', '按周报模板写一份周报', '套固定模板做周报', '模板：提案',
  '用可视化模板把下周三评审做成可视化报告页', '用时间线模板做一张日程页',
].map((text) => ({ text, spec: router.workArtifactSpec(text) }));
const defaultPath = [
  '做一份客户提案', '写本周周报', '做个方案', '做一个可视化页', '把今天的安排做成可视化页',
  '给带豆包去洗澡写份周报', '给带豆包去洗澡做一份给家人看的照护安排', '把下周三评审做成可视化报告页',
  '帮我写一份周报模板', '给这件事列个待办计划',
].map((text) => {
  const r = router.routeIntent(text);
  const m = router.materialIntentOf(text, r);
  return { text, intent: r.intent, formatHint: r.formatHint, material: !!(m && m.material), format: m && m.format, explicitTemplate: m && m.explicitTemplate };
});
const v2 = {
  plan_probe: {
    text: '给这件事列个待办计划',
    composer: router.composerRoute('给这件事列个待办计划').route,
    routeIntent: router.routeIntent('给这件事列个待办计划').intent,
    deterministicTaskEligible: reply.deterministicTaskEligible('给这件事列个待办计划'),
    material: !!(router.materialIntentOf('给这件事列个待办计划', router.routeIntent('给这件事列个待办计划')) || {}).material,
  },
  template_probe: {
    text: '帮我写一份周报模板',
    spec: router.workArtifactSpec('帮我写一份周报模板'),
    intent: router.routeIntent('帮我写一份周报模板').intent,
    material: !!(router.materialIntentOf('帮我写一份周报模板', router.routeIntent('帮我写一份周报模板')) || {}).material,
  },
};
// tidy / report 演示（干净输入逐字不变；脏输入去重/空节/缺口≤3）
const clean = '# 照护清单\n\n## 出门前\n- 提前 1 天预约\n- 出门前 2 小时别喂太多';
const dirty = '# 周报\n\n## 完成\n- 已预约\n- 已预约\n\n## 卡点\n\n\n## 下周\n- 带疫苗本\n- 待补充：A\n- 待补充：B\n- 待补充：C\n- 待补充：D\n\n## 空节\n';
const tidy = pipeline.tidyMaterialMarkdown(dirty);
const result = {
  generatedAt: new Date().toISOString(),
  note: '只读探针；真实 /api/chat + 脚本化模型 + 模板/质量/版本测试见 server/tomorrow/active-materials.test.mjs',
  workArtifactSpec: { probes: specHits, hijackCount: specHits.filter((x) => x.spec !== null).length, explicit },
  defaultModelMaterial: defaultPath,
  v2RedTeamFixes: v2,
  tidy: {
    cleanIdentity: pipeline.tidyMaterialMarkdown(clean) === clean,
    before: pipeline.materialQualityReport(dirty, { title: '周报' }),
    after: pipeline.materialQualityReport(tidy, { title: '周报' }),
    afterText: tidy,
  },
};
fs.writeFileSync(path.join(HERE, 'probe-result.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ hijackCount: result.workArtifactSpec.hijackCount, probes: result.workArtifactSpec.probes.length, explicitOk: explicit.every((x) => x.spec), defaultPathOk: defaultPath.every((x) => x.material), v2, tidyClean: result.tidy.cleanIdentity, before: result.tidy.before, after: result.tidy.after }, null, 2));
