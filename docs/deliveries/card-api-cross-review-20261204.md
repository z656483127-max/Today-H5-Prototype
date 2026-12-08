# 卡片API三轮交叉复审
分支gpt/card-api-feed-fix，续60af0c9。本轮不改前端、聊天或主仓未提交middleware，不部署生产。

## 已修
- P1：Feed适配只有actions注册无slots挂载，当前renderer只挂slots.actions，实际按钮不显示。显式把有效动作复制到默认槽，原禁用动作仍过滤。
- P2：give_brief迁移丢失正文形态，原来输出完整text；现用默认关闭expandable，摘要≤60字，完整正文保留。give_now保持完整。
- 防御边界：feedWire规范化在schema检查前补节点/深度/字符串预算，避免大输入先无限扩展；NaN/undefined数组/循环/过大字符串继续拒绝。

## 留给DSH前端的确认问题（当前分支源码静态证据，不冒充现场HTTP复现）
1. P1 public/card-v2-renderer.js FEEDBACK_URL=/api/tomorrow/manage/feedback，但已提交app路由只有manage与manage/recover；postFeedback发送{cardId,version,kind}，与已定POST /api/tomorrow/manage的action/operationId/targetType/targetId/targetVersion不匹配。需按docs/api/report-entry.md联调，保留202仅受理状态，不立即显示已处理。
2. P1 卡片version=1是迁移初始化版本，不是任务version/updatedAt/createdAt；不能拿ctx.version当reportTargetVersion。需要宿主按权威任务数据绑定目标版本，不能猜成1。report/adjust建议值字段也不能直接塞当前manage协议未定义字段。
3. P2 renderer渲染sections/actions/updatedAt，但没有消费card.evidence及migration.timing，来源/依据/不确定性目前仅保留在JSON中，不代表页面已经显示这些内容。应补展示或明确产品预期。

## 三轮证据
1. 追Feed producer→adapter→API→renderer实际挂载路径，找出上面字段与槽位落差。
2. 专项5/5，执行真实public/card-v2-renderer.js源码的结构DOM夹具，证明reply按钮挂载、details默认折叠且unknownBlocks为空；这不是浏览器、不是视觉/点击/网络测试。
3. schemaV2六组回归通过；全量最终2434/2434 exit0；架构13/13、跨级24/35；diffcheck通过。原始全量card-review-full-20261204.txt。受保护store保持5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。

未读取beta05私人数据，未跑真实3803 HTTP/浏览器；不能宣称所有前后端闭环已通过。前端文件为DSH写域，本轮仅提供具体修复指引，不抢改。
