// B3 图谱自动生长（cc 2026-12-08，ENGINEERING-LIST B3）：纯函数零依赖。
// 记忆维护那一次调用里顺带抽「他身边的人：名字/称呼 + 他和这人的关系」，写进 relationGraph（我 → 这个人，label=关系）。
// 用途（B4）：他说「我老婆喜欢什么」，记忆里写的是「王丽喜欢郁金香」——字面零重合；图谱里 王丽 的关系是「老婆」，
// 检索按「名字 + 关系叫法」两头都认，就能捞回来。
// 只记他明确说出的关系；不推测、不记公众人物/影视角色/假设的人。闸门 mentionsPerson 不过就不在提示词里加这件事（零额外成本）。

// 粗闸：提到亲属/社会关系称谓，或「小X/老X/X总/X老师」式称呼，或「叫X」「名叫X」
const KIN = '爸爸?|妈妈?|父亲|母亲|老爸|老妈|爷爷|奶奶|外公|外婆|姥姥|姥爷|哥哥?|姐姐?|弟弟?|妹妹?|儿子|女儿|孩子|闺女|老婆|老公|媳妇|丈夫|妻子|爱人|对象|男朋友|女朋友|男友|女友|岳父|岳母|公公|婆婆|舅舅|舅妈|姑姑|姨|叔叔|阿姨|表哥|表姐|表弟|表妹|堂哥|堂姐|侄子|外甥|孙子|孙女|同事|领导|老板|上司|下属|同学|室友|朋友|闺蜜|哥们|兄弟|邻居|老师|师傅|徒弟|客户|合伙人|医生';
const KIN_RE = new RegExp('(?:' + KIN + ')');
const SURNAME = '王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤';
const NAME_RE = new RegExp('(?:小|老|阿)[' + SURNAME + ']|[' + SURNAME + '](?:总|老师|医生|工|经理|主任|姐|哥|叔|阿姨)|(?:叫|名叫|名字是)\\p{sc=Han}', 'u');
export function mentionsPerson(text) {
  const t = String(text || '');
  if (t.replace(/\s+/g, '').length < 3) return false;
  return KIN_RE.test(t) || NAME_RE.test(t);
}

export const RELATION_TASK = '「身边的人」：他刚说的话里，如果明确提到了他身边的某个具体的人（家人、伴侣、朋友、同事、老师、医生…），' +
  '记下这个人的名字或他对这人的称呼（name），以及这人和他的关系（relation，用他的说法，如 老婆、女儿、同事、大学室友）。' +
  '例："我老婆王丽下周生日" → {"name":"王丽","relation":"老婆"}；"我妈最近腰疼" → {"name":"妈妈","relation":"妈妈"}；"小李也去" 没说关系 → {"name":"小李","relation":""}。' +
  '不记：他自己、公众人物/明星/影视角色、泛指的人（"别人""大家""有人"）、假设的人、别人家的亲戚（"同事的老婆"不记老婆）；' +
  '没有名字也不是唯一一个的泛称（"和同事聊天""遇到一个老同学""几个朋友"）不记——只有爸妈、老婆老公、女儿这类他只有一个的亲人可以用称呼当名字。拿不准就不记。';

const MAX_RELATIONS = 5;
const clean = (v, n) => String(v == null ? '' : v).replace(/[\s"'“”「」]/g, '').slice(0, n);
const BAD_NAME = /^(?:我|他|她|你|自己|别人|大家|有人|某人|他们|她们|我们|人家)$/;

export function parseRelations(value) {
  const arr = value && Array.isArray(value.relations) ? value.relations : [];
  const out = [];
  for (const r of arr) {
    if (!r || typeof r !== 'object') continue;
    const name = clean(r.name, 20);
    const relation = clean(r.relation, 12);
    if (!name || BAD_NAME.test(name) || out.some((x) => x.name === name)) continue;
    out.push({ name, relation: relation === name ? '' : relation });
    if (out.length >= MAX_RELATIONS) break;
  }
  return out;
}

// 关系 → 图谱层次：家人/伴侣 core；朋友/同事/同学/老师等 peripheral；说不清 stranger
const CORE = /爸|妈|父|母|爷|奶|外公|外婆|姥|哥|姐|弟|妹|儿|女|孩子|闺女|老婆|老公|媳妇|丈夫|妻|爱人|对象|男朋友|女朋友|男友|女友|岳|公公|婆婆|孙/;
const PERIPHERAL = /朋友|闺蜜|哥们|兄弟|同事|领导|老板|上司|下属|同学|室友|邻居|老师|师傅|徒弟|客户|合伙|医生|舅|姑|姨|叔|伯|表|堂|侄|甥/;
export function relationDepth(relation, name = '') {
  const s = String(relation || '') + ' ' + String(name || '');
  if (CORE.test(String(relation || '')) || (!relation && CORE.test(String(name || '')) && String(name).length <= 2)) return 'core';
  if (PERIPHERAL.test(s)) return 'peripheral';
  return 'stranger';
}

/** 抽出的关系 → relationGraph 的边（from 固定「我」，kind=fact，label=关系叫法） */
export function relationEdges(relations) {
  return (relations || []).map((r) => ({ from: '我', to: r.name, kind: 'fact', depth: relationDepth(r.relation, r.name), label: r.relation || '' }));
}

/** 图谱边 → 检索用的人物节点：名字 + 关系叫法（作别名）。「我老婆」→ 王丽 */
// 亲属常见同义叫法：「妈妈」节点也认「我妈/老妈/母亲」（单字「妈」太短不进，检索要求叫法 ≥2 字）
const KIN_SYNONYMS = [
  ['妈妈', '我妈', '老妈', '母亲', '妈'], ['爸爸', '我爸', '老爸', '父亲', '爸'], ['哥哥', '我哥', '哥'], ['姐姐', '我姐', '姐'],
  ['弟弟', '我弟', '弟'], ['妹妹', '我妹', '妹'], ['老婆', '媳妇', '妻子', '爱人'], ['老公', '丈夫', '爱人'], ['女儿', '闺女'],
  ['爷爷', '我爷爷'], ['奶奶', '我奶奶'], ['外婆', '姥姥'], ['外公', '姥爷'],
];
const kinAliases = (w) => { const g = KIN_SYNONYMS.find((x) => x.includes(w)); return g ? g.filter((x) => x !== w) : []; };

export function personNodesFromEdges(edges, actor = '') {
  const map = new Map();
  const add = (n, label) => {
    if (!n || n === '我' || n === actor) return;
    const node = map.get(n) || { name: n, aliases: [] };
    const lb = String(label || '').trim();
    for (const a of [lb, ...kinAliases(n), ...(lb ? kinAliases(lb) : [])]) if (a && a !== n && !node.aliases.includes(a)) node.aliases.push(a);
    map.set(n, node);
  };
  // 只认「我 → 某人」的边：关系页手动建的主题/地点节点（如「工作」「青岛」）不当人物，免得一提就带出一串无关事实
  // 规则版抽取（extractStore.extractRelations）写的是 from=actor、to=「我妈/老婆/王总」，同样是他身边的人，一并认（交叉验证补）
  for (const e of edges || []) if (e && (e.from === '我' || (actor && e.from === actor))) add(e.to, e.label);
  return [...map.values()];
}
