// 记忆主题词表（2026-12-11 记忆架构补强 #1）。
// 依据：Today Living Memory 把记忆按主题分组成层级（旅行计划 / 健康 / 攀岩…），不是平铺；
// 我方此前 theme 作用域字段抽取从不写，实数据 32 条全是 global 平铺。
// 约定：主题是「标签」不是「作用域」——落库为 fact.topic（不占 scope.theme），不改变可见性与注入口径。
// 本文件在 lib 层（无 server 依赖），提示词（lib/prompts.js）与服务端归类（server/tomorrow/memory/topics.js）共用同一份词表，
// 避免「提示词让模型写旅行、代码只认出行旅行」这种两套词表的口径漂移。
export const MEMORY_THEMES = Object.freeze([
  '家人朋友', '工作', '学习成长', '健康运动', '饮食', '出行旅行',
  '兴趣爱好', '居住生活', '钱和消费', '日程安排', '其他',
]);

export const MEMORY_THEME_LIST = MEMORY_THEMES.join('、');

/** 严格校验：只认词表内的主题（不做模糊映射，避免把「旅行」猜成别的类）。 */
export function isMemoryTheme(value) {
  return typeof value === 'string' && MEMORY_THEMES.includes(value);
}

/** 归一：词表内原样返回；已知同义说法映射到词表；其余返回 null（调用方留空，下次再归）。 */
const ALIASES = Object.freeze({
  旅行: '出行旅行', 旅游: '出行旅行', 出行: '出行旅行', 差旅: '出行旅行',
  健康: '健康运动', 运动: '健康运动', 健身: '健康运动', 身体: '健康运动',
  家庭: '家人朋友', 家人: '家人朋友', 朋友: '家人朋友', 人际: '家人朋友', 关系: '家人朋友',
  学习: '学习成长', 成长: '学习成长', 读书: '学习成长', 考试: '学习成长',
  工作: '工作', 职业: '工作', 事业: '工作', 项目: '工作',
  吃饭: '饮食', 饮食: '饮食', 口味: '饮食',
  爱好: '兴趣爱好', 兴趣: '兴趣爱好',
  居住: '居住生活', 生活: '居住生活', 家务: '居住生活',
  钱: '钱和消费', 消费: '钱和消费', 理财: '钱和消费', 财务: '钱和消费',
  日程: '日程安排', 安排: '日程安排', 时间: '日程安排',
  其他: '其他', 其它: '其他',
});
export function normalizeMemoryTheme(value) {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  if (MEMORY_THEMES.includes(t)) return t;
  return ALIASES[t] || null;
}
