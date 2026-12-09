// B3 图谱自动生长（cc 2026-12-08，ENGINEERING-LIST B3）：纯函数零依赖。
// 记忆维护那一次调用里顺带抽「他身边的人：名字/称呼 + 他和这人的关系」，写进 relationGraph（我 → 这个人，label=关系）。
// 用途（B4）：他说「我老婆喜欢什么」，记忆里写的是「王丽喜欢郁金香」——字面零重合；图谱里 王丽 的关系是「老婆」，
// 检索按「名字 + 关系叫法」两头都认，就能捞回来。
// 只记他明确说出的关系；不推测、不记公众人物/影视角色/假设的人。闸门 mentionsPerson 不过就不在提示词里加这件事（零额外成本）。

// KG-06：模型版与规则版共用同一套实体校验器（英文词/类别词/ID/占位名一律拒绝，不静默写进关系图）。
import { validatePersonName } from './entityValidate.js';
// KG-03：同人合并迁到 memory/personEntity.js（exact 归一 + 唯一亲属称谓别名桥）。
// 这里保留 personNodesFromEdges 的导出名/签名，只做委托——run-relation-eval / chat/context / 测试不用改 import。
import { personNodes, KIN_SYNONYMS as KIN_SYNONYM_GROUPS, kinKey as kinNormalize } from './personEntity.js';

export const KIN_SYNONYMS = KIN_SYNONYM_GROUPS;
export { kinNormalize as kinKey };

// 粗闸：提到亲属/社会关系称谓，或「小X/老X/X总/X老师」式称呼，或「叫X」「名叫X」
const KIN = '爸爸?|妈妈?|父亲|母亲|老爸|老妈|爷爷|奶奶|外公|外婆|姥姥|姥爷|哥哥?|姐姐?|弟弟?|妹妹?|儿子|女儿|孩子|闺女|老婆|老公|媳妇|丈夫|妻子|爱人|对象|男朋友|女朋友|男友|女友|岳父|岳母|公公|婆婆|舅舅|舅妈|姑姑|姨|叔叔|阿姨|表哥|表姐|表弟|表妹|堂哥|堂姐|侄子|外甥|孙子|孙女|同事|领导|老板|上司|下属|同学|室友|朋友|闺蜜|哥们|兄弟|邻居|老师|师傅|徒弟|客户|合伙人|医生';
const KIN_RE = new RegExp('(?:' + KIN + ')');
const SURNAME = '王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤';
const NAME_RE = new RegExp('(?:小|老|阿)[' + SURNAME + ']|[' + SURNAME + '](?:总|老师|医生|工|经理|主任|姐|哥|叔|阿姨)|(?:叫|名叫|名字是)\\p{sc=Han}', 'u');

// L2 关系时效：跳槽/离职信号（→ 旧「同事」边转 ended=前同事）。
// R-05/G-02 修复：跳槽只会把「我本人」的同事边转前同事——信号必须满足
//   ① 句子里有第一人称主语（我/咱/本人/自己；或「跳槽的是我」这种主语后置）；
//   ② 同一分句里没有第三人称主语（他/她/老张/小王/王总/我老婆/我同事…），否则换工作的是别人；
//   ③ 「从A去了B」只有 A 带公司/单位/团队等组织词时才算换工作（旅行句「我从北京去了上海」不算）。
// 无主语的句子保守返回 false：宁可少一次自动前同事，也不能因为一句第三人称的话把 actor 的同事边全部 ended。
const JOB_CHANGE_RE = /跳槽|离职|辞职|辞了职|换工作|换公司|换了工作|换了公司|换了家公司|跳去|跳到(?!水里)|从(?!家|公司|单位)[^，。！？\s]{1,12}(?:公司|集团|单位|部门|团队|工作室)(?:去了|跳到|换到|转去)/;
// 第三人称主语（换工作的另有其人）：代词 / 老X、小X、X总… / 「我+亲属或社会称谓」/ 「我们+组织」。
const THIRD_PERSON_SUBJECT_RE = new RegExp(
  '(?:他|她|他们|她们|' +
  '老[' + SURNAME + ']|小[' + SURNAME + ']|[' + SURNAME + '](?:总|经理|老师|工|主任|姐|哥|叔|姨))|' +
  '我(?:爸|妈|爸爸|妈妈|父亲|母亲|老爸|老妈|爷爷|奶奶|外公|外婆|姥姥|姥爷|哥|姐|弟|妹|儿子|女儿|孩子|闺女|老婆|老公|媳妇|丈夫|妻子|爱人|对象|男朋友|女朋友|男友|女友|岳父|岳母|公公|婆婆|舅舅|舅妈|姑姑|叔|阿姨|表哥|表姐|表弟|表妹|堂哥|堂姐|侄子|外甥|同事|朋友|领导|老板|上司|下属|同学|室友|闺蜜|邻居|老师|师傅|徒弟|客户|合伙人|医生|助理)|' +
  '我们(?:公司|团队|部门|组|领导|老板|同事|单位)'
);
const SELF_SUBJECT_RE = /我(?!们)|咱(?!们)|本人|自己/;
const CLAUSE_SPLIT_RE = /[，。！？；,;!?\n\r]+/;
// 「（跳槽）的是我」这类主语后置：信号词之后紧跟 是/还是/的就是 我。
const SELF_SUBJECT_AFTER_RE = /(?:是|还是|的就是)我/;

export function jobChangeSignal(text) {
  const t = String(text || '');
  if (t.replace(/\s+/g, '').length < 2) return false;
  for (const clause of t.split(CLAUSE_SPLIT_RE)) {
    const idx = clause.search(JOB_CHANGE_RE);
    if (idx < 0) continue;
    const before = clause.slice(0, idx);
    if (THIRD_PERSON_SUBJECT_RE.test(before)) continue;
    if (SELF_SUBJECT_RE.test(before)) return true;
    if (SELF_SUBJECT_AFTER_RE.test(clause.slice(idx))) return true;
  }
  return false;
}

export function mentionsPerson(text) {
  const t = String(text || '');
  if (t.replace(/\s+/g, '').length < 3) return false;
  return KIN_RE.test(t) || NAME_RE.test(t);
}

export const RELATION_TASK = '「身边的人」：他刚说的话里，如果明确提到了他身边的某个具体的人（家人、伴侣、朋友、同事、老师、医生…），' +
  '记下这个人的名字或他对这人的称呼（name），以及这人和他的关系（relation，用他的说法，如 老婆、女儿、同事、大学室友）。' +
  '一句里提到几个人就每人一条（"我爸和我哥周末来" → 爸爸、哥哥两条）。例："我老婆王丽下周生日" → {"name":"王丽","relation":"老婆"}；"我妈最近腰疼" → {"name":"妈妈","relation":"妈妈"}；"小李也去" 没说关系 → {"name":"小李","relation":""}。' +
  '不记：他自己、公众人物/明星/影视角色、泛指的人（"别人""大家""有人"）、假设的人、别人家的亲戚（"同事的老婆"不记老婆）；' +
  '没有名字也不是唯一一个的泛称（"和同事聊天""遇到一个老同学""几个朋友"）不记——只有爸妈、老婆老公、女儿这类他只有一个的亲人可以用称呼当名字。拿不准就不记。';

const MAX_RELATIONS = 5;
const SINGLE_KIN_FULL = { 爸: '爸爸', 妈: '妈妈', 哥: '哥哥', 姐: '姐姐', 弟: '弟弟', 妹: '妹妹', 爷: '爷爷', 奶: '奶奶' };
const fullKin = (w) => SINGLE_KIN_FULL[w] || w;
const clean = (v, n) => String(v == null ? '' : v).replace(/[\s"'“”「」]/g, '').slice(0, n);
const BAD_NAME = /^(?:我|他|她|你|自己|别人|大家|有人|某人|他们|她们|我们|人家)$/;

// KG-06：模型抽出的 name 与规则版过同一个实体校验器（research §4-问题1 解法3「两侧统一」）。
// 返回 {relations, rejects}；relation 为空表示没说关系（只有名字）。
export function parseRelationsDetailed(value, { knownAliases = new Set() } = {}) {
  const arr = value && Array.isArray(value.relations) ? value.relations : [];
  const relations = [];
  const rejects = [];
  for (const r of arr) {
    if (!r || typeof r !== 'object') continue;
    // 单字亲属称谓先补全再校验（模型常输出「爸」「哥」；校验器按设计拒单字，原先会把「我爸和我哥」里的人丢掉——cc 12-09 复测 p8 发现）
    const name = fullKin(clean(r.name, 20));
    const relation = fullKin(clean(r.relation, 12));
    if (!name || BAD_NAME.test(name) || relations.some((x) => x.name === name)) continue;
    const verdict = validatePersonName(name, { knownAliases });
    if (!verdict.ok) { rejects.push({ to: name, reason: verdict.reason }); continue; }
    relations.push({ name, relation: relation === name ? '' : relation });
    if (relations.length >= MAX_RELATIONS) break;
  }
  return { relations, rejects };
}

export function parseRelations(value, options) {
  return parseRelationsDetailed(value, options).relations;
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

/** 抽出的关系 → relationGraph 的边（from 固定「我」，kind=fact，label=关系叫法，origin=model 供关系页显示来源） */
export function relationEdges(relations) {
  return (relations || []).map((r) => ({ from: '我', to: r.name, kind: 'fact', depth: relationDepth(r.relation, r.name), label: r.relation || '', origin: 'model' }));
}

/** 图谱边 → 检索用的人物节点：名字 + 关系叫法（作别名）。「我老婆」→ 王丽（合并见 personEntity.js）。 */
export function personNodesFromEdges(edges, actor = '') {
  return personNodes(edges, actor);
}
