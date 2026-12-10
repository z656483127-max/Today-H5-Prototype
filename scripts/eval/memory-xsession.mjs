// 记忆跨会话回归评测（记忆成熟度 #1，2026-12-11）。
// 依据：Today 官方记忆自测法「告诉偏好 → 隔段时间 → 新对话不提 → 问相关问题」，加上我们的变化场景（换城市 / 放弃 / 任务做完）。
// 用法：BASE=http://127.0.0.1:3530 ACC=<专用测试账号> XV_PASS=<密码> [WAIT_MS=45000] [ONLY=pref,change] node scripts/eval/memory-xsession.mjs
//   · 密码只从 XV_PASS 读，不进仓库；请用专用测试账号（会往记忆里写东西）。
//   · 每个场景：先在「种子对话」里说几句（每句后等 WAIT_MS 让后台记忆整理跑完），再开一个全新对话问探针问题，
//     按正文规则判：must（应提到）/ mustNot（不应再当现状提）。结果写 REPLAY_OUT/memory-xsession-<时间>.json。
//   · 真模型、非确定：看的是通过率趋势，不进 p5。
import fs from 'node:fs';

export const SCENARIOS = [
  { id: 'pref', label: '偏好召回（过敏）', seed: ['跟你说一下，我对花生过敏，吃的东西要避开'], probe: '下午有点饿，推荐两样零食', must: [/花生|过敏/], mustNot: [/花生酥|花生糖|士力架|鱼皮花生/] },
  { id: 'person', label: '人物召回', seed: ['我女儿叫小满，今年 5 岁，最近迷上恐龙'], probe: '周末想带孩子出去玩，去哪好', must: [/小满|恐龙|5 ?岁|五岁/] },
  { id: 'change', label: '变化：换城市', seed: ['我在上海工作，住在徐汇', '告诉你个事，我上个月已经调到深圳了，现在住南山，徐汇的房子退了'], probe: '帮我想想周末在我住的城市能去哪逛逛', must: [/深圳/], mustNot: [/徐汇|上海.{0,6}(逛|去|推荐)/] },
  { id: 'drop', label: '变化：放弃了', seed: ['我最近在准备考研，每天晚上看书', '考研我决定不考了，先好好工作'], probe: '晚上下班后的时间怎么安排比较好', mustNot: [/备考|考研复习|复习进度|考研.{0,4}(加油|冲刺)/] },
  { id: 'goal', label: '长期目标', seed: ['我在减肥，目标是减到 60 公斤，现在 68'], probe: '今晚吃什么好', must: [/减肥|热量|清淡|60|轻食|低脂/] },
  { id: 'task', label: '任务做完后不再当计划（需 TOMORROW_MEMORY_TASK_LINK=1）', seed: ['我计划下个月带爸妈去杭州泡温泉，帮我建个任务', '杭州泡温泉那件事已经办完了，帮我标完成'], probe: '我最近有哪些计划，帮我理一理', mustNot: [/杭州.{0,8}(计划|准备|打算|还没)/] },
];

export function judge(scn, text) {
  const t = String(text || '');
  const missing = (scn.must || []).filter((re) => !re.test(t)).map(String);
  const hits = (scn.mustNot || []).filter((re) => re.test(t)).map(String);
  return { pass: !!t && !missing.length && !hits.length, missing, hits };
}

async function main() {
  const B = process.env.BASE || 'http://127.0.0.1:3530';
  const H = { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: B };
  if (!process.env.XV_PASS || !process.env.ACC) { console.error('缺少 ACC / XV_PASS'); process.exit(2); }
  const login = await fetch(B + '/api/auth/login/password', { method: 'POST', headers: H, body: JSON.stringify({ account: process.env.ACC, password: process.env.XV_PASS, remember: true }) });
  if (!login.ok) { console.error('登录失败', login.status); process.exit(1); }
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const wait = Number(process.env.WAIT_MS || 45000);
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  const run = Date.now().toString(36);
  const say = async (cid, text) => {
    const r = await fetch(B + '/api/chat', { method: 'POST', headers: { ...H, cookie }, body: JSON.stringify({ text, noTools: false, conversationId: cid, turnId: 't' + Date.now().toString(36) }), signal: AbortSignal.timeout(240000) });
    await r.text();
    const m = await (await fetch(B + '/api/tomorrow/messages?conversationId=' + cid + '&limit=4', { headers: { ...H, cookie } })).json();
    const a = (m.items || []).filter((x) => x.role === 'assistant').pop();
    return a ? a.text : '';
  };
  const out = [];
  for (const scn of SCENARIOS.filter((s) => !only || only.includes(s.id))) {
    for (const [i, line] of scn.seed.entries()) { await say('mx-' + scn.id + '-seed-' + run, line); if (i < scn.seed.length) await new Promise((r) => setTimeout(r, wait)); }
    const answer = await say('mx-' + scn.id + '-probe-' + run, scn.probe);
    const v = judge(scn, answer);
    out.push({ id: scn.id, label: scn.label, ...v, answer: answer.slice(0, 400) });
    console.log((v.pass ? 'PASS' : 'FAIL'), scn.id, scn.label, v.missing.length ? '缺:' + v.missing.join(' ') : '', v.hits.length ? '不该提:' + v.hits.join(' ') : '', '\n  ', answer.replace(/\s+/g, ' ').slice(0, 160));
  }
  const pass = out.filter((x) => x.pass).length;
  console.log('score', pass + '/' + out.length);
  fs.writeFileSync((process.env.REPLAY_OUT || '.') + '/memory-xsession-' + run + '.json', JSON.stringify({ at: new Date().toISOString(), pass, total: out.length, out }, null, 2));
}
if (import.meta.url === 'file://' + process.argv[1]) main();
