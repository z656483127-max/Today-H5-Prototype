// DEMO-ONLY 静态演示数据（非后端数据源）
// 使用边界：仅 demo/onboarding/share/settings(model,skills,layout)/routines/profile 的演示部分
// 真实数据入口：/api/today-pages/v2/*、/api/tasks、/api/diaries、/api/memories/overview、/api/health/overview、/api/{connectors,devices,channels,agent,pricing/status,config,browser/sessions,files}
// 假数据：用于 UI 骨架演示（后端接好后逐项替换）
export const TODAY_CARDS = [
  {
    id: 'c0', kind: 'brief', tagLabel: '产品页', accent: '#3b82f6',
    title: '四行对照定稿：一页从约 189KB 删到约 5KB',
    subtitle: '2026-11-14 20:41 定稿 · 只保留四行',
    body: [
      { type: 'progressCompare', items: [{ label: '初版', value: '约 189KB', ratio: 1 }, { label: '定稿', value: '约 5KB', ratio: 0.03 }] },
      { type: 'grid', items: [{ n: '01', k: '数据' }, { n: '02', k: '交付' }, { n: '03', k: '执行' }, { n: '04', k: '记忆' }] },
      { type: 'text', text: '这一页是功能差异化对照，连退四版后只留下这四行；用户偏好一屏看完、几行对照。' },
    ],
    actions: [{ id: 'a1', label: '起草对外说明', action: 'chat.fill', variant: 'primary', payload: '帮我起草这份四行对照的对外说明' }],
  },
  {
    id: 'c1', kind: 'weather', title: '上海今日阴天 9.5°C',
    subtitle: '全天 2.4~12.2°C，降水概率 0%，出门不必带伞',
    body: [
      { type: 'kv', items: [{ k: '当前', v: '阴 9.5°C' }, { k: '今日', v: '2.4~12.2°C' }, { k: '降水', v: '0%' }] },
      { type: 'text', text: '早晚温差接近 10°C，通勤建议加一件外套；午后 12°C 左右体感偏凉但无雨。' },
    ],
    actions: [{ id: 'a1', label: '问问穿衣建议', action: 'chat.fill', variant: 'primary' }],
  },
  {
    id: 'c2', kind: 'brief', title: '今天的三件事',
    subtitle: '日程 + 提醒',
    body: [
      { type: 'timeline', items: [{ time: '10:00', text: '项目周会（线上）' }, { time: '14:30', text: '和设计对齐 H5 原型' }, { time: '20:00', text: '晚间复盘' }] },
      { type: 'text', text: '下午的原型对齐是今天最重要的固定项，建议提前 10 分钟准备好待确认的交互点。' },
    ],
    actions: [{ id: 'a1', label: '准备会议要点', action: 'chat.fill', variant: 'primary' }],
  },
  {
    id: 'c3', kind: 'news', title: '今日资讯精选',
    subtitle: '来源：RSS',
    body: [{ type: 'list', items: ['AI 芯片供应链出现新变化，下游厂商调整备货节奏', '本地生活补贴新规落地，商家结算周期缩短', '多模态模型推理成本继续下降，长文本场景规模化', '本周值得关注的 5 个产品动向'] }],
    actions: [{ id: 'a1', label: '展开第一条', action: 'chat.fill', variant: 'primary' }],
  },
];

export const TASKS = [
  { id: 't1', title: '整理今天的三份会议纪要', status: 'running', progress: 60, due: '今天 18:00' },
  { id: 't2', title: '把项目周会的行动项拆成待办', status: 'waiting_user', progress: 100, due: '今天' },
  { id: 't3', title: '给客户回电话确认周五时间', status: 'queued', progress: 0, due: '明天 10:00' },
  { id: 't4', title: '上周项目周报', status: 'done', progress: 100, due: '已归档' },
];

export const ROUTINES = [
  { id: 'r1', title: '每天 9:00 早间简报', schedule: '每天 09:00', status: 'active' },
  { id: 'r2', title: '每周一 10:00 项目进展汇总', schedule: '每周一 10:00', status: 'active' },
  { id: 'r3', title: '每天 20:00 晚间复盘', schedule: '每天 20:00', status: 'paused' },
  { id: 'r4', title: '每月 1 日 订阅账单提醒', schedule: '每月 1 日 09:00', status: 'closed' },
];

export const MEMORIES = [
  { id: 'm1', domain: 'work', kind: 'preference', content: '每天 9 点需要看一次日报', createdAt: '2026-11-25' },
  { id: 'm2', domain: 'work', kind: 'fact', content: '正在做 H5 版 Today 原型，年底前要能演示', createdAt: '2026-11-24' },
  { id: 'm3', domain: 'life', kind: 'preference', content: '通勤偏好地铁，不喜欢开车', createdAt: '2026-11-20' },
  { id: 'm4', domain: 'projects', kind: 'summary', content: '项目 A 卡点是等后端接口联调', createdAt: '2026-11-18' },
];

export const HEALTH = {
  metrics: [
    { key: 'sleep', label: '睡眠时长', value: '7h12m', note: '近 7 天均值', trend: 'up' },
    { key: 'steps', label: '步数', value: '6,842', note: '今日', trend: 'flat' },
    { key: 'rhr', label: '静息心率', value: '58 bpm', note: '近 7 天均值', trend: 'down' },
    { key: 'hrv', label: 'HRV', value: '46 ms', note: '近 7 天均值', trend: 'up' },
    { key: 'weight', label: '体重', value: '68.4 kg', note: '昨日', trend: 'flat' },
    { key: 'spo2', label: '血氧', value: '97%', note: '昨夜均值', trend: 'flat' },
  ],
  report: '本周睡眠较上周多 24 分钟，静息心率下降 2 bpm；周三晚入睡偏晚，建议周三早些收尾。',
};

// P0-1 档名对齐：演示档位与后端 persona 风格枚举一致（温和/直接/幽默/默认），不扩档。
export const AGENT = {
  name: 'Today', userName: '你', character: 'default',
  characters: [
    { id: 'warm', label: '温和', desc: '更有情绪支持' },
    { id: 'direct', label: '直接', desc: '结论优先，少客套' },
    { id: 'humor', label: '幽默', desc: '轻松一点，玩笑点到为止' },
    { id: 'default', label: '默认', desc: '用本来的方式说' },
  ],
  rapport: { points: 1280, level: '熟悉', nextLevel: '默契' },
};

export const MODELS = [
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', multiplier: 1, free: true },
  { id: 'minimax-m3.1-flash', name: 'MiniMax M3.1 Flash', multiplier: 1, free: true },
  { id: 'glm-5.4-pro', name: 'GLM 5.4 Pro', multiplier: 4, pro: true, note: '资源紧张，可能不稳定' },
  { id: 'glm-5.3-pro', name: 'GLM 5.3 Pro', multiplier: 4, pro: true },
  { id: 'glm-5.3-flash', name: 'GLM 5.3 Flash', multiplier: 1, free: true, current: true },
  { id: 'qwen-3.8-flash', name: 'Qwen3.8 Flash', multiplier: 1, free: true },
  { id: 'qwen-3.8-max-pro', name: 'Qwen3.8 Max Pro', multiplier: 5, pro: true },
];

export const CONNECTORS = [
  { id: 'calendar', name: '日历', desc: '安排日程、提醒重要会议', category: '办公协作', status: 'connected' },
  { id: 'mail', name: '邮箱', desc: '梳理邮件、找出待回复', category: '办公协作', status: 'connected' },
  { id: 'notion', name: 'Notion', desc: '查找笔记、整理知识', category: '办公协作', status: 'disconnected' },
  { id: 'feishu', name: '飞书', desc: '查看资料、安排日程', category: '办公协作', status: 'disconnected' },
  { id: 'wechat', name: '微信', desc: '接收消息、发起对话', category: '生活出行', status: 'connected' },
];

export const SKILLS = [
  { id: 's1', name: '日报生成', source: '官方', desc: '把当天的工作记录整理成日报', enabled: true, connectors: ['calendar', 'mail'] },
  { id: 's2', name: '会议纪要', source: '官方', desc: '把会议录音整理成结论与待办', enabled: true, connectors: [] },
  { id: 's3', name: '周报汇总', source: '官方', desc: '汇总本周任务与进展，输出周报', enabled: false, connectors: ['notion'] },
  { id: 's4', name: '表格整理', source: '官方', desc: '把零散数据整理成表格', enabled: false, connectors: [] },
  { id: 's5', name: '邮件回复草稿', source: '社区', desc: '根据上下文起草回复', enabled: false, connectors: ['mail'] },
  { id: 's6', name: '我的项目模板', source: '自建', desc: '按我的项目结构整理资料', enabled: true, connectors: [] },
];

export const CHANNELS = [
  { id: 'wechat', name: '微信', desc: '扫码关联后，在微信里发消息即可使用', status: 'connected' },
  { id: 'dingtalk', name: '钉钉', desc: '需要管理员开通机器人权限', status: 'disconnected' },
  { id: 'telegram', name: 'Telegram', desc: '海外可用', status: 'disconnected' },
];

export const PLANS = [
  { id: 'free', name: '免费', price: '¥0', quota: '基础额度', features: ['每日 1 次简报', '基础模型'] },
  { id: 'pro', name: 'Pro', price: '¥29/月', quota: '进阶额度', features: ['多档模型', '记忆无限', '定时任务'], current: true },
  { id: 'pro_plus', name: 'Pro+', price: '¥59/月', quota: '高级额度', features: ['Pro 全部', '优先级调度'] },
  { id: 'ultra', name: 'Ultra', price: '¥129/月', quota: '最高额度', features: ['Pro+ 全部', '专属支持'] },
];

export const USAGE = {
  remaining: 88,
  used: 12,
  resetLeft: 0,
  items: [
    { kind: '日常对话', used: 5, freeByModel: true },
    { kind: '任务执行', used: 0, freeByModel: true },
    { kind: '建议与提醒', used: 0, free: true },
    { kind: '高复杂度任务', used: 0 },
    { kind: '定时任务', used: 0 },
    { kind: '每日简报', used: 5 },
  ],
};

// 实机设备列表
export const DEVICES = {
  connected: [
    { id: 'pc', name: 'WIN-37FQ9QLFHPN', status: '在线', icon: '💻' },
    { id: 'cloud', name: '云电脑', status: '24 小时可用', icon: '🖥️' },
    { id: 'iphone', name: 'iPhone 13 (iOS 18.7)', status: '24 小时可用', icon: '📱', more: true },
  ],
  more: [
    { id: 'looki', name: 'Looki' },
    { id: 'plaud', name: 'Plaud' },
    { id: 'plaud-intl', name: 'Plaud（海外版）' },
    { id: 'xinliqiu', name: '心力球' },
  ],
};

// 实机技能列表（当前账号可见）
export const SKILLS_LIVE = [
  { id: 'wecom', name: 'wecom', desc: 'Trigger when the user names an enterprise WeChat surface — 企业微信、企微、WeCom、企业微信日程…', unauthorized: true },
  { id: 'today-reminders-cn', name: 'today-reminders-cn', desc: '识别用户明确或隐含的提醒需求，选择合适的提醒方式，创建、查询、修改或取消提醒。' },
  { id: 'taxi-booking', name: 'taxi-booking', desc: 'Use when the user wants to hail or book a taxi or ride (打车、叫车、约车) via Didi or Caocao…' },
  { id: 'spreadsheet', name: 'spreadsheet', desc: 'Trigger ONLY when the user names Excel or a local .xlsx / .csv / .tsv file…' },
  { id: 'slides', name: 'slides', desc: 'Trigger ONLY when the user names PowerPoint or a .pptx file specifically…' },
  { id: 'skill-installer', name: 'skill-installer', desc: '安装新技能（按自然语言描述创建/安装）。' },
];

// 实机聊天工具
export const CHANNELS_LIVE = {
  default: '微信',
  connected: [{ id: 'wechat', name: '微信', desc: '在微信中与助手聊天', icon: '💬' }],
  available: [{ id: 'dingtalk', name: '钉钉' }, { id: 'telegram', name: 'Telegram' }],
};

export const SETTINGS_NAV = [
  { group: '账号与安全', items: [{ label: '账号', href: '/settings', desc: '手机号、昵称、退出登录' }] },
  { group: '订阅', items: [
    { label: '模型', href: '/settings/model', desc: '选择使用的大模型与倍率' },
    { label: '用量', href: '/settings/subscription', desc: '剩余额度与用量明细' },
  ] },
  { group: '连接器', items: [
    { label: '连接应用', href: '/settings/connectors', desc: '飞书、钉钉、邮箱等' },
    { label: '连接设备', href: '/settings/devices', desc: '本机、云电脑、手机' },
    { label: '技能', href: '/settings/skills', desc: '已启用技能与授权' },
    { label: '连接聊天工具', href: '/settings/channels', desc: '微信、钉钉、Telegram' },
  ] },
  { group: '通用', items: [
    { label: '通知', href: '/settings/general', desc: '消息通知、入会提醒' },
    { label: '快捷键', href: '/settings/general', desc: '快速聊天、搜索、侧栏、设置' },
    { label: '启动与运行', href: '/settings/general', desc: '开机自启、防休眠' },
    { label: '分享链接管理', href: '/settings/general', desc: '已生成分享链接' },
  ] },
  { group: '其他', items: [
    { label: '关于 Today', href: '/settings/general', desc: '版本与协议' },
    { label: '联系支持', href: '/settings/general', desc: '反馈与帮助' },
  ] },
];

export const ONBOARDING_STEPS = [
  { id: 'name', title: '先认识一下', desc: '给助手起个名字，之后随时可改', input: '助手名字' },
  { id: 'user', title: '怎么称呼你', desc: '它会用这个称呼和你说话', input: '你的称呼' },
  { id: 'avatar', title: '选个头像', desc: '预设、生成或之后上传' },
  { id: 'connector', title: '连一个常用应用', desc: '日历或邮箱，选一个就能开始（可跳过）' },
  { id: 'memory', title: '让它记住你', desc: '可以先说一条偏好，例如"我每天 9 点看日报"' },
  { id: 'notify', title: '什么时候提醒你', desc: '早报 09:00、晚报 21:00，可改' },
  { id: 'privacy', title: '数据怎么用', desc: '数据只用于给你提供服务，可随时导出或删除' },
  { id: 'done', title: '都准备好了', desc: '进入 Today，先看看今天的简报' },
];

export const SHARE_SAMPLE = {
  token: 'demo',
  card: TODAY_CARDS[1],
  sharedBy: '你的朋友',
  at: '2026-11-25',
};

// 今日页批次分组（对应实机「昨天 · 早间简报」这类分组）
export const SECTION = [
  { title: '今天 · 早间简报', ids: ['c1', 'c2'] },
  { title: '昨天 · 晚间复盘', ids: ['c0', 'c3'] },
];


// ===== 实机结构（健康/日记/日历/浏览器）=====
export const HEALTH_SOURCES = [
  { id: 'apple', name: 'Apple Health', desc: '连接', status: 'connect', icon: '🍎' },
  { id: 'whoop', name: 'WHOOP', desc: '即将开放', status: 'soon', icon: 'Ⓦ' },
  { id: 'more', name: '更多', desc: '查看更多', status: 'more', icon: '◉' },
];

export const HEALTH_TODAY = [
  { key: 'sleep', label: '睡眠', icon: '🌙', kind: 'bar', data: [3, 2, 4, 1, 2, 3, 4] },
  { key: 'rhr', label: '静息心率', icon: '🧡', kind: 'line', data: [3, 5, 4, 6, 5, 4, 6, 5, 4] },
  { key: 'hrv', label: 'HRV', icon: '💛', kind: 'line', data: [4, 3, 5, 4, 6, 5, 4, 6, 5] },
  { key: 'steps', label: '步数', icon: '🚶', kind: 'bar', data: [4, 6, 5, 7, 3, 4, 6] },
];

export const DIARIES = [
  { date: '2026-11-24', weekday: '周二', day: '24', title: '白板，和一条没接上的线', excerpt: '今天真正落地的事只有一件：下午四点到五点之间，提醒买一个白板。我把「四五点」折中成 16:30，在 iPhone 提醒事项里建好，响一次。' },
  { date: '2026-11-23', weekday: '周一', day: '23', title: '名字还空着的那一屏', excerpt: '这一天我能记下的只有一条——我自己发出的早安简报。它写在刚过午夜的时候，日历已经是 23 号，我说的却还是 22 号周日。' },
  { date: '2026-11-22', weekday: '周日', day: '22', title: '结构与名字之间，空着的地方', excerpt: '今天是小雪。节气里有雪，天气如何我不知道，只知道这一天在记录里几乎没留下人的痕迹——我照例早上开口，对面没有回应。' },
  { date: '2026-11-21', weekday: '周六', day: '21', title: '空着的那个名字', excerpt: '今天没有对话，只有我早上的一次交班。把这句话也算进来的话，今天真正的进展是零——但零本身也说明了点什么。' },
  { date: '2026-11-20', weekday: '周五', day: '20', title: '记忆和执行，一天之内两头对上了', excerpt: '早上先接着 11-17 那张定位卡往下做：给定位句配两条支撑，一条走记忆，一条走执行，每条不超过一行。' },
  { date: '2026-11-18', weekday: '周三', day: '18', title: '先问我是什么，再问我你是什么', excerpt: '上午你连问了三个问题：是不是 24 小时在线、是不是云电脑、app 退了还能不能给你发消息。前两个是关于技术的，第三个不是。' },
];

export const CALENDAR_EVENTS = [];

export const BROWSER_STATE = { connected: false, message: '无法连接浏览器' };
