// A3 三种简报服务化（规则模板版）：早报/晚报/健康简报 后端生成。
// 纯函数、零 IO、零模型调用、不编造：
//   无数据 → 各字段空字符串；每份 ≤200 字；无评分/百分比/连续天数等焦虑指标词。
// 输入形状（与路由 app/api/tomorrow/briefs 的读取链对齐）：
//   tasks   : store.tasks.list 形状（{id,name,description,disposition:'pending'|'done'|'deferred'|null,result}）
//   facts   : 记忆列表（当前模板未消费，保留给后续扩展，绝不据此编内容）
//   events  : 事件列表（照见，当前模板未消费，保留给后续扩展，绝不据此编内容）
//   dayState: readDayState(...).values 形状（bodyState: {value,at}）或 {bodyState:'…'} 直传
//   nowText : 生成时刻。timeZone 是用户日历的 IANA 时区；缺省沿用运行环境的本地日。
export { BRIEF_MAX, MORNING_TITLE_MAX, taskTitleOf, bodyStateTextOf, briefDayFormatter, briefDayRange } from './presentation/dailyBriefs.js';
export { composeBriefs } from './application/taskBriefs.js';
