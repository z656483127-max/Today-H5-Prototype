// 记忆基准·干草堆（cc 2026-12-07，R1 饱和后的交叉验证）：R1 每题只有 1–3 句历史，原话总量远低于
// EPISODE_ALL_CAP（12000 字）——情景记忆永远走「全量档」，检索路径一次都没被真模型考过。
// 这里在题目历史之前铺 N 句与题目无关的日常闲聊（分散在之前 60 天、每 8 句一个会话），
// 逼原话总量超过全量档，考的是「大历史里还捞不捞得到」（对标 LongMemEval 的 haystack 设定）。
// 不放宠物/家人/工作这类题目常考的话题（r1h：干草堆里的「猫挠沙发」被拒答题的回答引用，判官看不到干草堆，误判编造）。
// 确定性：同一 seed 同一输出。与题目撞词的句子（题目原话/问句里的二字词）剔掉，免得造成真冲突。

const SUBJECTS = ['今天', '昨天', '这两天', '早上', '晚上', '中午', '周末', '刚才'];
const BODIES = [
  '天气有点闷，像要下雨', '楼下新开了一家面馆，排队的人挺多', '看了两集纪录片，讲深海鱼的',
  '地铁上人特别多，差点没挤上去', '煮了一锅绿豆汤', '电梯又坏了，爬了八层楼', '小区里在修路，吵得很',
  '追的那部剧更新了，结局有点仓促', '翻出一本旧相册，看了半天', '泡了一壶普洱', '阳台上的绿萝冒新芽了',
  '快递放错了柜子，找了好久', '耳机左边没声音了', '下午困得不行，喝了杯美式', '把冬天的被子拿出来晒了',
  '楼上装修，电钻声响了一上午', '刷到一个做菜视频，想试试红烧茄子', '路边的银杏叶全黄了', '洗衣机发出怪声',
  '和同事聊了会儿养花的事', '手机屏幕摔裂了一个角', '去超市买了点水果', '傍晚的晚霞特别好看',
  '外卖送晚了半小时', '听了一张老专辑', '书架上的书该整理了', '学了一首新歌的副歌',
  '窗外有人在放风筝', '给植物换了个大点的盆', '雨伞落在公司了', '路上遇到一个老同学', '把抽屉里的旧电线清了一遍',
  '在公园坐了会儿', '换了个新的鼠标垫', '剪了个头发，有点短', '尝了一家新开的奶茶店', '咖啡洒在键盘上了',
];
const TAILS = ['。', '，挺无聊的。', '，还行吧。', '，哈哈。', '。随便说说。', '，就这样。'];

function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
const bigrams = (t) => { const a = Array.from(String(t || '').replace(/[^\p{Script=Han}]/gu, '')); return new Set(a.slice(0, -1).map((c, i) => c + a[i + 1])); };

export function haystackUtterances(n, { seed = 7, avoidText = '' } = {}) {
  const avoid = bigrams(avoidText);
  const pool = [];
  for (const s of SUBJECTS) for (const b of BODIES) {
    const line = s + b;
    if ([...bigrams(line)].some((g) => avoid.has(g))) continue;
    pool.push(line);
  }
  const r = rng(seed); const out = [];
  for (let i = 0; i < n; i++) out.push(pool[Math.floor(r() * pool.length)] + TAILS[Math.floor(r() * TAILS.length)]);
  return out;
}

// 铺到 firstAtMs 之前的 days 天里：每 perConv 句一个会话，均匀分布、按时间先后
export function haystackPlan(n, firstAtMs, { days = 60, perConv = 8, seed = 7, avoidText = '' } = {}) {
  const lines = haystackUtterances(n, { seed, avoidText });
  const span = days * 864e5; const start = firstAtMs - span - 3600e3;
  return lines.map((text, i) => ({ text, conversationId: 'hay' + Math.floor(i / perConv), at: start + Math.floor((span * i) / Math.max(1, n)) }));
}
