// 数据驱动的卡片生成器：按"数据源 + 随机组合"生成卡片
// 目的：后期可替换为真实数据（天气/日程/任务/记忆/健康/新闻），渲染层完全不变

const rand = (seed) => {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
};
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const pickN = (rng, arr, n) => {
  const copy = [...arr];
  const out = [];
  for (let i = 0; i < n && copy.length; i++) out.push(copy.splice(Math.floor(rng() * copy.length), 1)[0]);
  return out;
};
const uid = (() => { let i = 0; return (p = 'card') => `${p}_${Date.now().toString(36)}_${(i++).toString(36)}`; })();

// ---------- 数据池（后期由接口替换） ----------
const POOL = {
  weather: [
    { city: '上海', cond: '阴', temp: 9.5, min: 2.4, max: 12.2, rain: 0 },
    { city: '上海', cond: '多云', temp: 12.1, min: 6.0, max: 15.3, rain: 10 },
    { city: '上海', cond: '小雨', temp: 14.2, min: 11.0, max: 17.6, rain: 80 },
  ],
  agenda: [
    ['10:00', '项目周会（线上）'],
    ['14:30', '和设计对齐 H5 原型'],
    ['20:00', '晚间复盘'],
    ['09:30', '客户电话：确认周五排期'],
    ['16:00', '整理本周项目风险清单'],
  ],
  news: [
    'AI 芯片供应链出现新变化，下游厂商调整备货节奏',
    '本地生活补贴新规落地，商家结算周期缩短',
    '多模态模型推理成本继续下降，长文本场景规模化',
    '本周值得关注的 5 个产品动向',
    '国产操作系统生态新增 3 家硬件厂商',
    '跨境支付新规征求意见，个人汇款额度调整',
  ],
  tasks: [
    { title: '整理今天的三份会议纪要', status: '进行中', progress: 60 },
    { title: '把周会行动项拆成待办', status: '等待你回复', progress: 100 },
    { title: '给客户回电话确认周五时间', status: '排队中', progress: 0 },
    { title: '补上项目 A 的验收清单', status: '进行中', progress: 35 },
  ],
  memories: [
    '每天 9 点需要看一次日报',
    '通勤偏好地铁，不喜欢开车',
    '项目 A 卡点是等后端接口联调',
    '习惯在晚上 8 点整理当天记录',
  ],
  health: [
    { label: '睡眠', value: '7h12m', delta: '+24min' },
    { label: '静息心率', value: '58 bpm', delta: '-2' },
    { label: '步数', value: '6,842', delta: '+12%' },
    { label: 'HRV', value: '46 ms', delta: '+3' },
  ],
  projects: [
    { name: '项目 A', status: '等后端联调', risk: '接口延期 3 天' },
    { name: 'H5 原型', status: '页面已完成 60%', risk: '缺文件中心' },
    { name: '项目 B', status: '需求评审中', risk: '范围偏大' },
  ],
  insights: [
    '过去 7 天你的会议集中在下午，上午是深度工作窗口',
    '你有 3 次在晚上 10 点后记录想法，建议加一条晚间提醒',
    '本周任务完成率 68%，比上周高 9%',
  ],
};

const ACCENTS = { weather: '#3b82f6', brief: '#f59e0b', news: '#6366f1', task: '#10b981', memory: '#a855f7', health: '#ef4444', market: '#0ea5e9', insight: '#f97316' };
const TAGS = { weather: '天气', brief: '日程', news: '资讯', task: '任务', memory: '记忆', health: '健康', market: '行情', insight: '洞察' };

function action(label, payload, variant = 'primary') {
  return { id: uid('act'), label, action: 'chat.fill', payload, variant };
}

// ---------- 各类型卡片生成 ----------
const GENERATORS = {
  weather(rng) {
    const w = pick(rng, POOL.weather);
    const advice = w.rain > 50 ? '出门带伞' : '不必带伞';
    return {
      kind: 'weather', tagLabel: TAGS.weather, accent: ACCENTS.weather,
      title: `${w.city}今日${w.cond} ${w.temp}°C`,
      subtitle: `全天 ${w.min}~${w.max}°C，降水概率 ${w.rain}%，${advice}`,
      body: [
        { type: 'kv', items: [{ k: '当前', v: `${w.cond} ${w.temp}°C` }, { k: '今日', v: `${w.min}~${w.max}°C` }, { k: '降水', v: `${w.rain}%` }] },
        { type: 'text', text: w.rain > 50 ? `今天有雨，通勤记得提前 15 分钟；鞋子选防滑的。` : `早晚温差 ${(w.max - w.min).toFixed(1)}°C，通勤建议加一件外套。` },
      ],
      actions: [action('问问穿衣建议', `今天${w.city} ${w.min}~${w.max}°C、${w.cond}，帮我搭配一套通勤穿搭`)],
    };
  },
  brief(rng) {
    const items = pickN(rng, POOL.agenda, 3).sort();
    return {
      kind: 'brief', tagLabel: TAGS.brief, accent: ACCENTS.brief,
      title: '今天的重点',
      subtitle: `${items.length} 项固定安排`,
      body: [
        { type: 'timeline', items: items.map(([time, text]) => ({ time, text })) },
        { type: 'text', text: `建议把最重要的那项（${items[1]?.[1] || items[0][1]}）提前准备 10 分钟。` },
      ],
      actions: [action('准备会议要点', `帮我准备今天 ${items[0][0]} 那件事的要点`)],
    };
  },
  news(rng) {
    const list = pickN(rng, POOL.news, 4);
    return {
      kind: 'news', tagLabel: TAGS.news, accent: ACCENTS.news,
      title: '今日资讯精选',
      subtitle: '来自你关注的领域',
      body: [{ type: 'list', items: list }],
      actions: [action('展开第一条', `展开：${list[0]}`)],
    };
  },
  task(rng) {
    const ts = pickN(rng, POOL.tasks, 2);
    return {
      kind: 'task', tagLabel: TAGS.task, accent: ACCENTS.task,
      title: '手上正在推进的事',
      subtitle: `${ts.length} 个任务需要关注`,
      body: [{ type: 'checklist', items: ts.map((t) => ({ text: `${t.title}（${t.status}）`, done: t.progress === 100 })) }],
      actions: [action('帮我排一下优先级', '帮我把手上这些任务按优先级排一下')],
    };
  },
  memory(rng) {
    const m = pick(rng, POOL.memories);
    return {
      kind: 'memory', tagLabel: TAGS.memory, accent: ACCENTS.memory,
      title: '我记得你的一个习惯',
      subtitle: '来自最近的对话',
      body: [{ type: 'quote', text: m, cite: '记忆' }],
      actions: [action('这条还准确吗', `我想确认一下这条记忆还准确吗：${m}`)],
    };
  },
  health(rng) {
    const hs = pickN(rng, POOL.health, 3);
    return {
      kind: 'health', tagLabel: TAGS.health, accent: ACCENTS.health,
      title: '本周健康小结',
      subtitle: '睡眠与恢复在变好',
      body: [
        { type: 'kv', items: hs.map((h) => ({ k: h.label, v: h.value })) },
        { type: 'text', text: `和上周比：${hs.map((h) => `${h.label} ${h.delta}`).join('、')}。` },
      ],
      actions: [action('看看详细报告', '帮我看看这周健康数据的详细变化')],
    };
  },
  project(rng) {
    const p = pick(rng, POOL.projects);
    return {
      kind: 'brief', tagLabel: '项目', accent: '#8b5cf6',
      title: `${p.name}：${p.status}`,
      subtitle: `风险：${p.risk}`,
      body: [
        { type: 'kv', items: [{ k: '状态', v: p.status }, { k: '风险', v: p.risk }] },
        { type: 'callout', tone: 'warn', text: `如果 ${p.risk} 不解决，本周的验收会被推迟。建议今天先确认依赖方。` },
      ],
      actions: [action('帮我列跟进清单', `帮我列一份 ${p.name} 的跟进清单`)],
    };
  },
  insight(rng) {
    const text = pick(rng, POOL.insights);
    return {
      kind: 'insight', tagLabel: TAGS.insight, accent: ACCENTS.insight,
      title: '一个观察',
      subtitle: '根据你最近 7 天的记录',
      body: [{ type: 'callout', tone: 'info', text }],
      actions: [action('帮我调整一下', '根据这个观察，帮我调整一下日程安排')],
    };
  },
  market(rng) {
    const up = rng() > 0.4;
    const pct = (rng() * 2).toFixed(2);
    return {
      kind: 'market', tagLabel: TAGS.market, accent: ACCENTS.market,
      title: `你关注的基金今日 ${up ? '+' : '-'}${pct}%`,
      subtitle: up ? '较昨日回升，波动正常' : '小幅回调，无需操作',
      body: [
        { type: 'chart', chart: 'bar', data: [3, 4, 3, 5, 4, 6, 5, 7], label: '近 8 日' },
        { type: 'text', text: up ? '今天没有需要操作的点，继续持有即可。' : '回调在正常区间，先观察两天。' },
      ],
      actions: [action('看看详情', '帮我看下这几只基金最近的表现')],
    };
  },
};

const TYPES = Object.keys(GENERATORS);

/**
 * 生成卡片
 * @param {number} count 数量
 * @param {number} seed  随机种子（相同 seed 结果确定，便于截图复现）
 * @param {string[]} kinds 指定类型（可选）
 */
export function generateCards({ count = 6, seed = Date.now(), kinds } = {}) {
  const rng = rand(seed);
  const types = kinds && kinds.length ? kinds : pickN(rng, TYPES, Math.min(count, TYPES.length));
  const out = [];
  for (let i = 0; i < count; i++) {
    const type = types[i % types.length];
    const gen = GENERATORS[type];
    if (!gen) continue;
    const card = gen(rng);
    out.push({
      id: uid('card'),
      ...card,
      meta: { source: 'generated', seed, generatedAt: new Date().toISOString(), type },
      feedback: null,
      createdAt: Date.now() - i * 1000,
    });
  }
  return out;
}

export const CARD_TYPES = TYPES;
