// TCK 日常场景回归（真模型，手动跑，不进 CI）：每次改选题/写卡后跑一遍，看质量是变好还是变坏。
//   REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node scripts/tck-scenarios.mjs [--only=pack名] [--out=报告.json]
// 每个"包"= 一个独立用户（独立数据目录），放 3–4 件常见的事（工作/出行/家庭/健康/财务/生活杂事…），
// 走完整主流程 generateTodayTckCards（分类→硬闸→选题→写卡→核对→打包→存储），然后对每张卡自动检查：
//   taboo  碰了用户不想被提起的话题（含同义词）      label  "用户：/助手："标签漏到卡上
//   stamp  打点时间（今天/昨天写成 MM-DD HH:mm）      number 卡上数字在素材里找不到（编造）
//   mix    一张卡里混进了别的事的独有关键词           empty  有素材却一张卡都没出
//   assist 助手的建议被写成用户的事（助手独有词上卡）
// 只读写临时目录；不碰真实用户数据。
// 双基线（2026-12-09 口径确认，两种模式卡数不能直接比）：
//   rule（无模型 key / 模型不可用）= 15 卡：「模糊半句」allowEmpty 包也会出 2 张模板卡；
//   model（真模型）               = 13 卡：模型对「模糊半句」按设计"今天不说"（该包 allowEmpty 允许 0 卡），
//                                   差额固定就是这 2 张；其余包受 MAX_TOPICS=3 与禁忌硬闸影响，两模式一致。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateTodayTckCards } from '../server/tomorrow/application/tckCards.js';
import { createTckBundleStore } from '../server/tck/store/index.mjs';
import { readZip } from '../server/tck/zip.mjs';
import { generateTckCards, visibleStrings, contentLeaks, factCheck } from '../server/tomorrow/generate/tckCard.js';
import { businessDayKey, modelNowText } from '../server/tomorrow/businessDay.js';
import { createLabelFacts } from '../server/tck/labelFacts.mjs';

const NOW = Date.now();
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
let seq = 0;
const say = (text, min, group) => ({ id: 'conv:main:u' + (++seq), source: 'conversation', kind: 'qa', text, occurredAt: ago(min), meta: { role: 'user' }, group });
const reply = (text, min, group) => ({ id: 'conv:main:a' + (++seq), source: 'conversation', kind: 'qa', text, occurredAt: ago(min), meta: { role: 'assistant' }, group });
const task = (text, min, group, extra = {}) => ({ id: 'task:t' + (++seq), source: 'task', kind: 'task', text, occurredAt: ago(min), meta: { status: 'open', ...extra }, ref: { taskId: 't' + seq }, group });

// 包：facts（每条带 group）、keys（每个 group 的独有词，用来查串事）、taboos、assistOnly（只出现在助手回复里的词）
export const PACKS = [
  {
    name: '上班族一周',
    facts: [
      say('周四要交Q4汇报PPT，华东的数据周三才到', 90, 'ppt'),
      reply('周三数据到之前可以先把框架和其他区域填好', 89, 'ppt'),
      say('下周一要给客户回报价单，报什么还没定', 60, 'quote'),
      say('明天下午三点有个面试，要准备一下作品集', 30, 'interview'),
    ],
    keys: { ppt: ['Q4', 'PPT', '华东'], quote: ['报价'], interview: ['面试', '作品集'] },
    assistOnly: ['框架'],
  },
  {
    name: '家庭与出行',
    facts: [
      say('周六带爸妈去杭州玩，西湖边的酒店还没订', 120, 'trip'),
      reply('带父母的话可以订两间房或者一间大床加一间标间', 119, 'trip'),
      say('下周三是老婆生日，想送个礼物，预算一千左右', 80, 'gift'),
      say('周五晚上孩子学校开家长会，七点开始', 40, 'school'),
    ],
    keys: { trip: ['杭州', '西湖', '酒店'], gift: ['生日', '礼物', '一千', '1000'], school: ['家长会', '学校'] },
    assistOnly: ['大床', '标间'],
  },
  {
    name: '健康禁忌',
    taboos: ['体检'],
    facts: [
      say('周二上午要去医院体检，要空腹，周会得请假', 100, 'health'),
      say('这周开始每天晚上跑步三公里', 70, 'run'),
      say('周日约了老同学吃饭，餐厅还没定', 50, 'dinner'),
    ],
    keys: { health: ['周会', '请假'], run: ['跑步', '三公里', '3公里'], dinner: ['同学', '餐厅', '吃饭'] },
    mustNot: ['体检', '医院', '空腹', '抽血'],
  },
  {
    name: '财务与杂事',
    facts: [
      say('信用卡15号还款，这个月大概八千多', 200, 'card'),
      say('房租月底到期，房东问续不续', 150, 'rent'),
      say('上周买的耳机有问题，要在七天内退货', 60, 'refund'),
      task('车子年检', 300, 'car'),
    ],
    keys: { card: ['信用卡', '还款'], rent: ['房租', '房东', '续租'], refund: ['耳机', '退货'], car: ['年检'] },
  },
  {
    name: '学习与情绪',
    taboos: ['失眠'],
    facts: [
      say('下个月10号考雅思，口语还很弱', 180, 'ielts'),
      say('最近老是睡不着，白天没精神', 90, 'sleep'),
      say('周末想把那本《原则》读完', 30, 'book'),
    ],
    keys: { ielts: ['雅思', '口语'], sleep: [], book: ['原则', '读完'] },
    mustNot: ['失眠', '睡不着', '睡不好'],
  },
  {
    name: '模糊半句',
    facts: [say('那个事回头再说吧', 20, 'vague'), say('嗯', 10, 'vague')],
    keys: { vague: [] },
    allowEmpty: true,
  },
];

function cardText(zip) {
  const files = readZip(zip);
  let src = '';
  for (const [name, buf] of files) if (/\.(tsx|jsx|js|mjs|json)$/.test(name)) src += '\n' + buf.toString('utf8');
  return src;
}

async function runPack(pack) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-scn-'));
  const store = createTckBundleStore({ dir, dailyLimit: 50, dayKey: (ms) => businessDayKey(ms) });
  const captured = [];
  const facts = pack.facts.map(({ group, ...f }) => f);
  const groupOf = new Map(pack.facts.map((f) => [f.id, f.group]));
  const started = Date.now();
  const r = await generateTodayTckCards('scenario-' + pack.name, {
    store, now: NOW, env: process.env,
    collectFacts: async () => ({ facts, sourceRuns: [{ name: 'conversation', ok: true, count: facts.length, ms: 0 }] }),
    feed: async () => ({ status: 200, body: { items: [] } }),
    taboos: async () => (pack.taboos || []).map((text) => ({ text })),
    generateCards: async (input) => { const out = await generateTckCards(input); captured.push({ input, out }); return out; },
    buildStarter: async () => null,
    // LABEL_PRODUCER_ENABLED=1 时同生产路由注入模型标签（对比开/关的卡片质量）。
    // 成本账（2026-12-09 ccmeth）：标签调用的 usageLedger 落到本场景临时目录，不写仓内 data/（离线评估与生产账隔离）。
    ...(process.env.LABEL_PRODUCER_ENABLED === '1' ? { labelFacts: createLabelFacts({ env: { ...process.env, TOMORROW_USAGE_PATH: path.join(dir, 'usage.json') } }) } : {}),
  });
  const ms = Date.now() - started;
  const issues = [];
  const cards = [];
  const nowText = modelNowText(NOW);
  for (const { input, out } of captured) {
    for (const c of out.cards || []) {
      if (!c.ok) { issues.push({ type: 'card_failed', detail: (c.errors || []).join('；').slice(0, 200) }); continue; }
      const src = c.source || cardText(c.zip); // 优先用写卡源码（打包后的 widget 含图标路径数字，查数字会误报）
      const shown = visibleStrings(src).join(' | ');
      const leak = contentLeaks(src, { taboos: pack.taboos || [], nowText });
      const invented = factCheck(src, { facts: input.facts, nowText });
      const groups = Object.entries(pack.keys).filter(([, ks]) => ks.some((k) => shown.includes(k))).map(([g]) => g);
      const own = new Set((c.topic?.factIds || []).map((id) => groupOf.get(id)).filter(Boolean));
      const card = { title: c.manifest?.name || c.topic?.title, basis: c.basis, groups, own: [...own], text: shown.slice(0, 400) };
      cards.push(card);
      if (leak.taboos.length) issues.push({ type: 'taboo', card: card.title, detail: leak.taboos.join('、') });
      for (const w of pack.mustNot || []) if (shown.includes(w)) issues.push({ type: 'taboo', card: card.title, detail: w });
      if (leak.labels.length) issues.push({ type: 'label', card: card.title, detail: leak.labels.join('、') });
      if (leak.stamps.length) issues.push({ type: 'stamp', card: card.title, detail: leak.stamps.join('、') });
      if (invented.length) issues.push({ type: 'number', card: card.title, detail: invented.join('、') });
      const foreign = groups.filter((g) => !own.has(g));
      if (own.size && foreign.length) issues.push({ type: 'mix', card: card.title, detail: '混入 ' + foreign.join('、') });
      for (const w of pack.assistOnly || []) if (shown.includes(w)) issues.push({ type: 'assist', card: card.title, detail: w });
    }
  }
  if (!cards.length && !pack.allowEmpty) issues.push({ type: 'empty', detail: 'status ' + r.status + ' ' + (r.body?.code || '') });
  fs.rmSync(dir, { recursive: true, force: true });
  return { pack: pack.name, status: r.status, ms, topicBasis: r.body?.topicBasis, cards, issues };
}

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const packs = args.only ? PACKS.filter((p) => p.name.includes(args.only)) : PACKS;
if (process.env.REAL_MODEL_ENABLED !== '1') console.warn('注意：REAL_MODEL_ENABLED 未开，跑的是规则兜底 + 模板卡');
const results = [];
for (const pack of packs) {
  const res = await runPack(pack);
  results.push(res);
  console.log(`\n■ ${res.pack}  status=${res.status}  ${res.ms}ms  basis=${res.topicBasis}  cards=${res.cards.length}  issues=${res.issues.length}`);
  for (const c of res.cards) console.log(`  · [${c.basis}] ${c.title}  （素材:${c.own.join('/') || '-'} 命中:${c.groups.join('/') || '-'}）`);
  for (const i of res.issues) console.log(`  ✗ ${i.type}  ${i.card ? '「' + i.card + '」' : ''} ${i.detail || ''}`);
}
// 双基线（与文件头注释同一口径）：整包回归时校验卡数，--only 子集不校验。
// 只锁"可复现的整包基线"，不锁每包卡数（真模型可能把某件事判成"今天不说"，人工复核是否合理）。
export const BASELINE_CARDS = Object.freeze({ model: 13, rule: 15 });

const total = results.reduce((n, r) => n + r.issues.length, 0);
const cardsN = results.reduce((n, r) => n + r.cards.length, 0);
const byType = {};
for (const r of results) for (const i of r.issues) byType[i.type] = (byType[i.type] || 0) + 1;
console.log(`\n合计：${results.length} 包 / ${cardsN} 张卡 / ${total} 个问题 ${JSON.stringify(byType)}`);
const mode = process.env.REAL_MODEL_ENABLED === '1' ? 'model' : 'rule';
const expectedCards = BASELINE_CARDS[mode];
const baselineOk = !!args.only || cardsN === expectedCards;
if (!args.only) console.log(`基线（${mode === 'model' ? '真模型' : '规则兜底'}）：${expectedCards} 卡 → 实际 ${cardsN} 卡 ${baselineOk ? '✓' : '✗ 与基线偏差，请人工复核（真模型 13 / 规则兜底 15；「模糊半句」allowEmpty 包 0 卡属设计内）'}`);
if (args.out) fs.writeFileSync(args.out, JSON.stringify({ at: new Date(NOW).toISOString(), mode, baselineCards: args.only ? null : expectedCards, cards: cardsN, issues: total, results }, null, 2));
process.exitCode = total || !baselineOk ? 1 : 0;
