// UI-ONLY 结构常量（非数据源）：首启引导 8 步
// 依据：产品资料 + 实机引导页结构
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
