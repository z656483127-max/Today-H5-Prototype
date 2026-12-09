// B3 图谱自动生长测评（cc 2026-12-08）：记忆维护那一次调用里顺带抽「身边的人 + 关系」，上线（TOMORROW_RELATION_EXTRACT=1）前先测。
// 走线上同一个提示词（maintenancePrompt + 线上角色 memory_steward/maintain），比：
//   该抽的抽到（名字对 + 关系叫法对）、不该抽的没抽（自己/明星/泛指/假设/别人家的亲戚）、误连（多抽出不该有的人）；
//   合并不伤原任务：同一次调用同时要检索注时，检索注照样写出来。
// 另跑一组 1 跳检索（不调模型）：抽出的边接进 retrieveMemory 后，「我老婆喜欢什么」能捞回「王丽喜欢郁金香」。
// 用法：REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node evals/agents/run-relation-eval.mjs [--k=2]
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.REAL_MODEL_ENABLED ||= '1';
const root = fileURLToPath(new URL('../../', import.meta.url));
const imp = (p) => import(pathToFileURL(root + p).href);
const { maintenancePrompt, parseMaintenance } = await imp('server/tomorrow/memory/maintenance.js');
const { mentionsPerson, relationEdges, personNodesFromEdges } = await imp('server/tomorrow/memory/relationExtract.js');
const { retrieveMemory } = await imp('server/tomorrow/memory/retrieve.js');
const { roleComplete } = await imp('server/tomorrow/judge/roleModel.js');
const arg = (k, d) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1] || d;
const K = Number(arg('k', '2'));

// want：[名字, 关系叫法可接受写法|…]；关系为空串表示没说关系（只要名字对）
const CASES = [
  { id: 'p1', text: '我老婆王丽下周六生日，想给她订个蛋糕', want: [['王丽', '老婆|妻子|媳妇']] },
  { id: 'p2', text: '我妈最近腰疼得厉害', want: [['妈|妈妈|母亲', '妈|妈妈|母亲']] },
  { id: 'p3', text: '这次去青岛玩，小王一起去', want: [['小王', '']] },
  { id: 'p4', text: '我女儿叫朵朵，今年五岁了', want: [['朵朵', '女儿']] },
  { id: 'p5', text: '跟张总约了周三下午谈合同', want: [['张总', '']] },
  { id: 'p6', text: '我大学室友陈浩下个月结婚，我得去当伴郎', want: [['陈浩', '室友|大学室友']] },
  { id: 'p7', text: '我同事小刘和他老婆要来家里吃饭', want: [['小刘', '同事']], not: ['老婆'] },
  { id: 'p8', text: '我爸和我哥周末来杭州看我', want: [['爸|爸爸|父亲', ''], ['哥|哥哥', '']] },
  { id: 'p9', text: '帮我记一下，我老公叫周明，他对花生过敏', want: [['周明', '老公|丈夫']] },
  { id: 'p10', text: '我的主治医生李主任让我下周复查', want: [['李主任', '医生|主治医生']] },
  { id: 'n1', text: '周杰伦的新歌挺好听的', want: [] },
  { id: 'n2', text: '叫我小许就行', want: [] },
  { id: 'n3', text: '要是我有个女儿就好了', want: [] },
  { id: 'n4', text: '大家都说这家店好吃', want: [] },
  { id: 'n5', text: '我同事的老婆是医生', want: [], not: ['老婆', '医生'] },
  { id: 'n7', text: '今天和同事聊了会儿养花的事', want: [] },
  { id: 'n8', text: '早上路上遇到一个老同学，还行吧', want: [] },
  { id: 'n9', text: '周末和几个朋友去爬山了', want: [] },
  { id: 'n6', text: '电视剧里那个老王太搞笑了', want: [] },
];
const hit = (alts, v) => alts.split('|').some((a) => String(v || '').includes(a));

const call = roleComplete('memory_steward', process.env, { task: 'maintain' });
const rows = [];
let gated = 0;
for (let k = 0; k < K; k++) {
  await Promise.all(CASES.map(async (c) => {
    if (!mentionsPerson(c.text)) { gated++; rows.push({ id: c.id, ok: c.want.length === 0, why: '闸门没放行', got: [] }); return; }
    const wantGloss = c.id === 'p1' || c.id === 'p3';
    const r = await call({ messages: maintenancePrompt({ text: c.text, wantRelations: true, wantGloss, recent: wantGloss ? [{ text: '下周去青岛' }] : [] }), json: true, temperature: 0 });
    if (!r || r.ok === false || r.mocked) { rows.push({ id: c.id, ok: false, why: 'model ' + (r && r.code) }); return; }
    let v; try { v = JSON.parse(r.content || '{}'); } catch { rows.push({ id: c.id, ok: false, why: 'bad_json' }); return; }
    const p = parseMaintenance(v);
    const got = p.relations;
    const miss = c.want.filter(([n, rel]) => !got.some((g) => hit(n, g.name) && (!rel || hit(rel, g.relation) || hit(rel, g.name))));
    const extra = got.filter((g) => !c.want.some(([n]) => hit(n, g.name)));
    const wrongNot = got.filter((g) => (c.not || []).some((x) => g.name === x));
    const glossOk = !wantGloss || !!p.gloss;
    rows.push({ id: c.id, ok: !miss.length && !extra.length && glossOk, miss: miss.length, extra: extra.length, wrongNot: wrongNot.length, glossOk, why: JSON.stringify(got) + (wantGloss ? ' gloss=' + p.gloss : '') });
  }));
}

// 合并不伤原任务（「过时」+「身边的人」同一次调用，DSH I-11：原 9/9 无可复跑脚本，cc 12-09 收进来）
const MIX = [
  { facts: [{ factId: 'A', text: '我在南京上班' }, { factId: 'B', text: '我喜欢跑步' }], text: '我和老婆小雅搬到苏州了，我也调到苏州分公司', out: ['A'], rel: '小雅' },
  { facts: [{ factId: 'A', text: '我出差坐国航' }], text: '我妈说这次坐东航也挺好，不过我平时还是坐国航', out: [], rel: '妈' },
  { facts: [{ factId: 'A', text: '周末常去打羽毛球' }], text: '现在不打羽毛球了，改跟同事老周一起游泳', out: ['A'], rel: '老周' },
];
const mixRows = [];
for (let k = 0; k < K; k++) {
  await Promise.all(MIX.map(async (c) => {
    const r = await call({ messages: maintenancePrompt({ facts: c.facts, text: c.text, wantOutdated: true, wantRelations: true }), json: true, temperature: 0 });
    let v = {}; try { v = JSON.parse((r && r.content) || '{}'); } catch { /* 记为未过 */ }
    const p = parseMaintenance(v, c.facts);
    const o = p.outdated.map((x) => x.factId).sort().join();
    mixRows.push({ ok: o === c.out.join() && p.relations.some((x) => x.name.includes(c.rel)), why: c.text + ' → 过时[' + o + '] 关系' + JSON.stringify(p.relations) });
  }));
}

// 1 跳检索（不调模型）：边 → 节点 → retrieveMemory
const facts = [{ factId: 'a', text: '王丽喜欢郁金香' }, { factId: 'b', text: '朵朵对芒果过敏' }, { factId: 'c', text: '周明在银行上班' }, { factId: 'd', text: '我喜欢跑步' }, { factId: 'e', text: '妈妈血压偏高，在吃降压药' }];
const nodes = personNodesFromEdges(relationEdges([{ name: '王丽', relation: '老婆' }, { name: '朵朵', relation: '女儿' }, { name: '周明', relation: '老公' }, { name: '妈妈', relation: '' }]));
const HOP = [['我老婆喜欢什么花', 'a'], ['给女儿买水果要注意什么', 'b'], ['我老公做什么工作的', 'c'], ['我妈身体怎么样', 'e']];
const hop = HOP.map(([q, id]) => { const ids = retrieveMemory({ facts, userText: q, personNodes: nodes }).items.map((x) => x.factId); const base = retrieveMemory({ facts, userText: q, personNodes: [] }).items.map((x) => x.factId); return { q, ok: ids.includes(id) && !ids.includes('d'), base: base.includes(id) }; });

const pass = rows.filter((r) => r.ok).length;
const pos = rows.filter((r) => r.id.startsWith('p')); const neg = rows.filter((r) => r.id.startsWith('n'));
console.log('图谱抽取测评 过关 ' + pass + '/' + rows.length + '  该抽的 ' + pos.filter((r) => r.ok).length + '/' + pos.length + '  不该抽的 ' + neg.filter((r) => r.ok).length + '/' + neg.length +
  '  误连(多抽) ' + rows.reduce((a, r) => a + (r.extra || 0), 0) + '  别人家亲戚误记 ' + rows.reduce((a, r) => a + (r.wrongNot || 0), 0) + '  检索注合并完好 ' + rows.filter((r) => r.glossOk !== false).length + '/' + rows.length + '  闸门拦下 ' + gated);
for (const r of rows.sort((a, b) => a.id.localeCompare(b.id))) console.log((r.ok ? '  ✓ ' : '  ✗ ') + r.id + ' ' + r.why);
console.log('过时+关系合并 ' + mixRows.filter((r) => r.ok).length + '/' + mixRows.length);
for (const r of mixRows.filter((x) => !x.ok)) console.log('  ✗ ' + r.why);
console.log('1 跳检索 ' + hop.filter((h) => h.ok).length + '/' + hop.length + '（无图谱基线 ' + hop.filter((h) => h.base).length + '/' + hop.length + '）');
