# Today 术语与意图词表（最小可复用版）

> 给 **cc / muse / gpt** 和人类共用的内部对照表，不是产品功能、不是运行时关键词路由器、不是用户词典。
> 单一事实源：`docs/glossary/lexicon.json`；本文件是给人读的简短总览 + 使用方式。
> 最后更新：2026-12-16

## 为什么只有这一版

- 只收**容易混淆的产品词**、**已知的路由/动作样例**、**agent 使用规则**；不追求全量同义词库。
- 词表只负责统一口径；模型/策略负责理解与判断，**不能拿它做 if/else 分词**。
- 路由有争议的例子标 `needs_product_decision`，不把测试期望当产品事实。

## 给 cc / muse / gpt 的用法

1. **读同一个源**：`docs/glossary/lexicon.json`，用里面的 `id` 指代术语/样例（例：`routine`、`plan`、`remind_milk`）。
2. 写文档/PR/测试时沿用 `zh` 与 `aliases`，不要另造一套名字；需要新叫法就加 `aliases`，不要悄悄改旧 `id`。
3. 测试/回归用例引用 `intentExamples.id`；`status=confirmed` 才可作为现口径，`needs_product_decision` 必须先找用户/产品确认。当前 5 条明确提醒/日程已按用户 2026-12-16 口径标为 `confirmed`（chat + 直接写入并核验回执）。
4. 不新增大而全词库、不做后端词库、不做用户词典页；确实需要扩展时按下面流程加。
5. 不把本地-only 路径/Key/密钥写进词表；本地状态（部署、计划任务、备份）由本地 operator 负责。

## 核心术语（人读版，完整字段以 JSON 为准）

| id | 中文 | 一句话 | 不要和什么混 |
|---|---|---|---|
| task | 任务 | 任务页读写的一件事；待办是它的显示说法 | 例程/日程/提醒 |
| routine | 例程 | 按天/周重复的定时任务 | 一次性任务/日程 |
| calendar_event | 日程 | 日历上的时间块 | 任务/例程/提醒 |
| reminder | 提醒 | 到点提示/通知的语义，不当作单独 API 对象 | 任务/日程/例程 |
| plan | 计划/草案 | 计划路由的待确认草案，未确认不算已建任务 | 聊天回复/已创建任务 |
| chat | 聊天/对话 | 普通对话路由；可直接回答或直接行动 | 计划/草案/旁聊 |
| side_conversation | 旁聊 | 与主对话隔离的独立对话 | 主对话/计划 |
| today_schedule | 今日安排 | Today 首屏的合并时间线，不是独立对象 | 单个日程/任务 |
| brief | 简报 | 每日摘要卡 | 记忆/日程 |
| inspiration | 灵感 | 灵感面板/快捷建议，不是记忆事实 | 记忆事实/简报 |
| memory | 记忆 | 对用户的长期了解集合，不等于聊天记录 | 聊天记录/画像 |
| fact | 事实 | 记忆里一条可读写条目 | 记忆候选/画像 |
| memory_candidate | 记忆候选 | 等用户确认后才长期生效的候选 | 已生效事实 |
| profile | 画像 | 我的/画像页的概要视图 | 事实/偏好 |
| preference | 偏好 | 长期偏好 | 事实/禁忌 |
| taboo | 禁忌 | 明确不想被提的话题 | 偏好 |
| relation | 关系库 | 人物/关系及上下文 | 事实/日程 |
| read_model_b1 | B1 视图 | 只读 today/tasks/memory/inbox | 旧接口/页面 |
| side_widget | 侧边实时组件 | 读视图的只读组件，不承担主页面读写 | 主页面/B1 |
| override | 热改 override | 管理台运行时覆盖，部署默认 fail-closed | env 默认值/代码 |
| release_gate | 发布门禁 | 预部署备份+override 声明+构建/重启/smoke | CI/手动重启 |
| nightly_e2e | 夜间真机回归 | 真实模型+浏览器的 keypath/everyday | p5/部署 smoke |
| known_baseline | 已知基线 | p5 既有失败白名单；当前应为 0 | Nightly 失败/忽略失败 |
| local_only | 本地-only | 只在本地机器的生产/Key/任务/证据，GitHub GPT 不可见 | GitHub 仓库/生产部署 |

## 意图/路由样例（只收关键样例）

| id | 用户说法 | 当前记录 | 状态 |
|---|---|---|---|
| remember_plate | 帮我记住：我的车牌是沪K91295 | chat / memory_write | confirmed（P3） |
| recall_plate | 我车牌号是多少？ | chat / memory_recall | confirmed（P4） |
| qa_card | 别用文字，直接用问答卡问我三个选择题… | chat / qa_card | confirmed（P6） |
| remind_milk | 提醒我明天买牛奶 | chat / 直接写入+回执（everyday 校验实际动作） | confirmed（2026-12-16 新口径） |
| wake_morning | 明天早上8点叫我起床 | chat / 直接写入+回执 | confirmed（2026-12-16 新口径） |
| rent_reminder | 下周三提醒我交房租 | chat / 直接写入+回执 | confirmed（2026-12-16 新口径） |
| dinner_eight | 今晚八点和老王吃饭 | chat / 直接写入+回执 | confirmed（2026-12-16 新口径） |
| interview_three | 明天下午三点面试 | chat / 直接写入+回执 | confirmed（2026-12-16 新口径） |

> 结论：用户 2026-12-16 已明确口径——**明确提醒/日程直接执行，必须核验实际写入和当轮回执；含糊指令才保留草案**。旧的 `plan` 期望已作废，最终分支的 `everyday-e2e.cjs` 已改为 `chat` + 实际动作校验；不能只看模型回复文本判断成功。

## 增改流程（复用，不膨胀）

1. 只加“确实引起过误解/返工”的词或“真实失败过”的说法；宁少勿多。
2. 先改 `lexicon.json`，再同步本 README 的总览；新增 id 不复用旧 id。
3. 跑校验：`node scripts/ops/validate-glossary.mjs`（检查 schema/重复 id/路由枚举/状态）。
4. 与代码/测试一起走 PR；涉及产品口径变化先在 PR 里引用 `intentExamples.id` 请用户确认。
5. 不在运行时导入 JSON、不做关键词匹配；不要把词表塞进用户界面。

## 最小示例（给 agent 的读取约定）

```js
// 测试/文档工具可按需读取，但不得做运行时关键词分流
import lexicon from '../../docs/glossary/lexicon.json' with { type: 'json' };
const byId = Object.fromEntries(lexicon.terms.map(t => [t.id, t]));
const sample = lexicon.intentExamples.find(e => e.id === 'remind_milk');
// sample.status === 'confirmed' → 当前口径为 chat + direct_write_and_receipt
// 后续新增的 needs_product_decision 仍必须先找用户/产品确认
```
