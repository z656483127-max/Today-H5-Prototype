// M2 原话检索注（cc 2026-12-08，思路同 Anthropic contextual retrieval：入库时给每段补上下文再建索引）。
// 情景记忆按原话检索，但碎片化的原话和问句常常零共同词：「17号回来。」接在前一天的「我12月15日去成都出差」之后，
// 问「成都出差住几晚」捞不回；「我在南京上班」问「在哪个城市工作」也对不上。离线召回实测（干草堆 1500 句、走检索档）
// 这类占剩余漏召回的绝大多数，词法手段（稀有词串线、同会话邻居）已经用尽。
// 做法：用户每说一句，后台让模型结合他最近说的几句，写一行「检索注」——把省略的主语/事情补全、把实体写成常用叫法、
// 加上会被问到的说法（城市、公司、行程、礼物…）。检索注只进索引，不给对话模型看、不当事实、不进记忆，
// 所以写错了最多是捞错一句原话（原话本身仍然按原文、带日期给模型）。
// 本模块只放纯函数；模型调用由 chat/admission 经 modelAccess 发起，结果写在消息条目的 gloss 字段。

const MAX_RECENT = 8;
const MAX_GLOSS = 120;

// 寒暄、纯语气、太短的不写注
export function needsGloss(text) {
  const t = String(text || '').replace(/\s+/g, '');
  if (t.length < 3) return false;
  if (/^(?:嗯+|哦+|好的?|好吧|行|可以|谢谢你?|多谢|哈+|ok|OK|收到|知道了|晚安|早安?|在吗)[。！!～~.]*$/u.test(t)) return false;
  return true;
}

export function glossPrompt(recent, text) {
  const ctx = (Array.isArray(recent) ? recent : []).slice(-MAX_RECENT)
    .map((r) => '- ' + String(r.text || '').replace(/\s+/g, ' ').slice(0, 160)).join('\n');
  return [
    { role: 'system', content: '你在给一个人说过的话做检索索引。给出他刚说的这句话，以及他之前不久说过的几句（可能是别的话题）。\n' +
      '写一行检索注：把这句话里省略的事情补全（"17号回来"如果接着"去成都出差"，就写"成都出差 12月17号回来 返程"），' +
      '把人名、地点、公司、物品写成常用叫法，并补上别人问起这件事时可能用的词（工作城市、行程、礼物、考试结果…）。\n' +
      '只依据这几句话，不推测没说的事；和之前几句无关就只写这句本身的要点。不超过 60 个字，空格分隔关键词或短语。\n' +
      '只输出 JSON：{"gloss":"…"}' },
    { role: 'user', content: (ctx ? '他之前说过：\n' + ctx + '\n\n' : '') + '他刚说：' + String(text).slice(0, 400) },
  ];
}

export function parseGloss(value) {
  const g = value && typeof value.gloss === 'string' ? value.gloss.replace(/\s+/g, ' ').trim() : '';
  return g ? g.slice(0, MAX_GLOSS) : '';
}
