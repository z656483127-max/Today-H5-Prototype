// R7.1 B3 · A3 材料探针（D5 客户版/缺口、星期时区、D6 版本登记契约）。只读、零网络、不写库。
// 运行：node docs/evidence/today-align-r7.1-20261215/a3/probe.mjs  → probe-result.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');
const imp = (rel) => import(new URL('file:///' + path.join(ROOT, rel).replace(/\\/g, '/')).href);
const pipeline = await imp('server/tomorrow/generate/workPipeline.js');
const router = await imp('server/tomorrow/intentRouter.js');

const CLIENT_MD = [
  '# 客户提案（客户版）· 12月15日（周一）', '',
  '## 一、问题', '此段待补', '',
  '## 二、方案与结果', '- 方案要点：待补', '- 预期结果：**待补**', '- 风险：待补', '',
  '## 三、报价表', '| 版本 | 报价 | 周期 |', '| --- | --- | --- |', '| 基础版 | 待补 | 待补 |', '| 标准版 | 待补 | 待补 |', '| 尊享版 | 待补 | 待补 |', '| 备注 | 待补 | 待补 |', '',
  '## 四、案例', '- 案例一：待补', '- 案例二：待补', '- 案例三：待补', '- 案例四：待补', '- 案例五：待补', '- 案例六：待补', '',
  '## 五、交付周期表', '| 阶段 | 时间 | 负责人 |', '| --- | --- | --- |', '| 启动 | 待补 | 待补 |', '| 设计 | 待补 | 待补 |', '| 开发 | 待补 | 待补 |', '| 验收 | 待补 | 待补 |', '| 上线 | 待补 | 待补 |', '| 维护 | 待补 | 待补 |', '',
  '## 六、下一步', '- 确认报价与案例', '',
].join('\n');
const tidy = pipeline.tidyMaterialMarkdownWithGaps(CLIENT_MD, { title: '客户提案（客户版）' });
const beforeQ = pipeline.materialQualityReport(CLIENT_MD, { title: '客户提案（客户版）' });
const afterQ = pipeline.materialQualityReport(tidy.markdown, { title: '客户提案（客户版）' });
const beforeMarkers = (CLIENT_MD.match(/待补/g) || []).length;
const afterMarkers = (tidy.markdown.match(/待补/g) || []).length;
const confirmBullets = (tidy.markdown.split('## 需要你确认')[1] || '').split('\n').filter((l) => l.trim().startsWith('-')).length;

const T = Date.parse('2026-12-15T00:30:00+08:00');
const weekday = {
  t: new Date(T).toISOString(),
  cases: [
    ['今日安排 · 12月15日（周一）', '今日安排 · 12月15日（周二）'],
    ['今天的安排 · 12月15日 周一', '今天的安排 · 12月15日 周二'],
    ['周报 2026年12月15日（星期一）', '周报 2026年12月15日（星期二）'],
    ['2026-12-15 周一', '2026-12-15 周二'],
  ].map(([input, want]) => ({ input, got: pipeline.correctShanghaiWeekdays(input, T), want, ok: pipeline.correctShanghaiWeekdays(input, T) === want })),
};
// PST 子进程：机器本地是 12-14，生成端仍按 Asia/Shanghai（12-15=周二）
const childScript = [
  'const t=Date.parse("2026-12-15T00:30:00+08:00");',
  'const wp=await import("./server/tomorrow/generate/workPipeline.js");',
  'const wt=await import("./server/tomorrow/workTime.js");',
  'const bd=await import("./server/tomorrow/businessDay.js");',
  'console.log("__R__"+JSON.stringify({tz:Intl.DateTimeFormat().resolvedOptions().timeZone,localDay:new Date(t).getDate(),fixed:wp.correctShanghaiWeekdays("12月15日（周一）",t),when:wt.humanWhen("2026-12-15T09:00:00+08:00"),now:bd.modelNowText(t)}));',
].join('');
const outPst = execFileSync(process.execPath, ['--input-type=module', '-e', childScript], { cwd: ROOT, env: { ...process.env, TZ: 'America/Los_Angeles' }, encoding: 'utf8' });
const pst = JSON.parse(outPst.split('\n').find((l) => l.startsWith('__R__')).slice(5));

const cues = ['把客户提案改成给客户看的版本', '给带豆包去洗澡写本周周报', '帮我写一份周报模板'].map((text) => {
  const r = router.routeIntent(text);
  return { text, intent: r.intent, formatHint: r.formatHint, material: router.materialIntentOf(text, r) };
});

const result = {
  generatedAt: new Date().toISOString(),
  d5_client_version: {
    before: { gapMarkers: beforeMarkers, quality: beforeQ },
    after: { gapMarkers: afterMarkers, quality: afterQ, gapCount: tidy.gapCount, confirmBullets, gaps: tidy.gaps },
    hasOneConfirmSection: (tidy.markdown.match(/## 需要你确认/g) || []).length === 1,
    noTableInMain: !/^\s*\|.*\|\s*$/m.test(tidy.markdown.split('## 需要你确认')[0]),
    gapsMatchBullets: tidy.gaps.length === confirmBullets,
    cleanIdentity: (() => { const c = '# 周报\n\n## 进展\n- 完成评审'; return pipeline.tidyMaterialMarkdown(c) === c; })(),
  },
  weekday_shanghai: { ...weekday, pstChild: pst },
  material_cues: cues,
  note: '真实 /api/chat + 脚本化模型全链路（客户版 gaps/回复对账/星期/新版本登记）见 server/tomorrow/active-materials.test.mjs ⑥⑦⑧⑫；定向测试日志见同目录 targeted-tests.log。',
};
fs.writeFileSync(path.join(HERE, 'probe-result.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({
  d5: { beforeMarkers, afterMarkers, beforeGaps: beforeQ.gapLines, afterGaps: afterQ.gapLines, confirmBullets, gapCount: tidy.gapCount, hasOneConfirm: result.d5_client_version.hasOneConfirmSection, noTable: result.d5_client_version.noTableInMain, gapsMatch: result.d5_client_version.gapsMatchBullets, cleanIdentity: result.d5_client_version.cleanIdentity },
  weekday: { ok: weekday.cases.every((c) => c.ok), pst },
  cues: cues.map((c) => [c.text, c.intent, !!(c.material && c.material.material), c.material && c.material.update]),
}, null, 2));
