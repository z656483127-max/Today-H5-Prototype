# 长尾回归测试报告：输入框意图路由 90 句（DSH 任务②）

> 日期：2026-12-06 ｜ 基线：master `7ba6538` ｜ 被测：`server/tomorrow/intentRouter.js` 的 `composerRoute` / `routeIntent` / `doneStatement`（**只读，未改**）
> 新增：`evals/intent/composer-longtail.mjs`（90 句可跑脚本）｜ 复现：`node evals/intent/composer-longtail.mjs`

## 一、结论

90 句长尾中 **通过 63 句、未通过 27 句**。未通过分三类：

- **A. 漏判 16 句**（应 plan 现 chat）：① 口语路由 10 句 + ② 计划 6 句。集中在：口语时间词缺（下班/一会儿/过两天/礼拜X）、动作词缺（视频/开个会/写/定下来/裸"取"）、**doneStatement 把"未来计划句尾带 了"误判成已完成**。
- **B. 误判 3 句**（应 chat 现 plan）：含糊陈述「明天可能去不了」、选择疑问「…还是…」、否定提醒「明天不用提醒我了」。
- **C. 口头完成未识别 8 句**（route 已是 chat，但 `doneStatement=false`，聊天层不会自动标完成）：接/收到/扔/上/打印/拿/喝 等口语动词与「报告交了，放心吧」类句尾。
- **D. 附加只读复现（影响面，见第九节）**：A 类里的 4 句未来计划（月底/过两天/下班前/明早）被 `doneStatement` 判成"已完成"；聊天链路 `chat.js:43` 每轮先调 `autoCompleteSpoken`，会按名字把同名**未完成**任务直接标完成。

另：③ 中有 1 句属**侥幸命中**（「钱已经转过去了」靠句尾"去了"通过，"转"不在 `DONE_VERB`），列在第七节口径提示，建议一并核。

## 二、汇总

| 组 | 句数 | PASS | 未通过 | 未通过构成 |
|---|---:|---:|---:|---|
| ① 口语路由 | 40 | 27 | 13 | 漏判 10 / 误判 3 |
| ② 计划 | 30 | 24 | 6 | 漏判 6 |
| ③ 口头完成 | 20 | 12 | 8 | 未识别 8 / 被当任务 0 |
| **合计** | **90** | **63** | **27** | — |

## 三、A. 漏判清单（应 plan 现 chat，16 句）

| # | 句 | 现路由(原因码) | 现intent | 疑似缺口 |
|---:|---|---|---|---|
| 1 | 下班顺路买点菜 | chat(composer-chat) | chat | "下班"单独不在 PLAN_TIME_RE（只认 下班前/下班后） |
| 2 | 明天帮我把快递取了 | chat(composer-chat) | chat | 动作表只有"取快递/取件…"，"把…取了"不命中 |
| 3 | 明天上午十点跟客户视频 | chat(composer-chat) | chat | 动作表无"视频"（只有 开会/会议） |
| 4 | 晚上八点开个会 | chat(composer-chat) | chat | 动作表是"开会"，"开个会"不命中 |
| 5 | 今晚十点前把报告写完 | chat(composer-chat) | chat | 动作表无"写"（有意留给文档规则，但本句确是要办的事） |
| 6 | 一会儿去趟超市 | chat(composer-chat) | chat | "一会儿"不在时间词表 |
| 7 | 过两天给张总回个电话 | chat(composer-chat) | chat | "过两天"不在时间词表 |
| 8 | 这礼拜天去爬山 | chat(composer-chat) | chat | "礼拜X"不在时间词表（只认 周X/周末） |
| 9 | 月底之前把论文交了 | chat(composer-done) | chat | doneStatement 把未来计划误判成已完成（句尾"交了"） |
| 10 | 周六早上陪孩子上兴趣班 | chat(composer-chat) | chat | "上…课"不匹配"上兴趣班"；"陪"不在动作表 |
| 11 | 过两天把水电费交了 | chat(composer-done) | chat | "过两天"不在时间词表；且 doneStatement 把"交了"误判成已完成 |
| 12 | 下礼拜二去体检 | chat(composer-chat) | chat | "礼拜X"不在时间词表（只认 周X/周末） |
| 13 | 周五下班前把周报交了 | chat(composer-done) | chat | doneStatement 把未来计划误判成已完成（句尾"交了"） |
| 14 | 下周四前把方案定下来 | chat(composer-chat) | chat | "定下来"不在动作表（"方案"也不在动作表） |
| 15 | 明天下班顺路把快递取了 | chat(composer-chat) | chat | "下班"不在时间词表；动作表无裸"取" |
| 16 | 明天早上把药吃了 | chat(composer-done) | chat | doneStatement 把未来计划误判成已完成（句尾"吃了"） |

## 四、B. 误判清单（应 chat 现 plan，3 句）

| # | 句 | 现路由(原因码) | 现intent | 疑似缺口 |
|---:|---|---|---|---|
| 1 | 明天可能去不了 | plan(composer-time-action) | chat | 时间+动作"去"命中 → plan（误判） |
| 2 | 明天上午开会还是下午开会 | plan(composer-time-action) | task | "还是"未进疑问口径 → plan（误判） |
| 3 | 明天不用提醒我了 | plan(composer-time-action) | task | 否定段被剥掉后，时间+动作"提醒"仍按原句命中 → plan（误判） |

## 五、C. 口头完成未识别清单（doneStatement=false，8 句）

| # | 句 | 现路由(原因码) | done | 疑似缺口 |
|---:|---|---|---:|---|
| 1 | 孩子接回来了 | chat(composer-chat) | false | DONE_VERB 无"接"；"回来了"尾缀不匹配 |
| 2 | 快递收到了 | chat(composer-chat) | false | "收到"不是"收+了/收+好…"的可选尾缀组合 |
| 3 | 我把垃圾扔了 | chat(composer-chat) | false | DONE_SET_RE 动词集无"扔" |
| 4 | 课已经上完了 | chat(composer-chat) | false | DONE_VERB 无"上"；"完了"结尾不匹配 |
| 5 | 我把报告打印出来了 | chat(composer-chat) | false | DONE_SET_RE 动词集无"打印"；"出来了"不匹配 |
| 6 | 体检报告拿到了 | chat(composer-chat) | false | DONE_VERB 无"拿"；"到了"不匹配 |
| 7 | 报告交了，放心吧 | chat(composer-question) | false | 句尾"吧"打断 DONE_TAIL_RE；逗号后半句 |
| 8 | 我把牛奶喝完了 | chat(composer-chat) | false | DONE_SET_RE 动词集无"喝" |

## 六、D. 口头完成被当任务（route=plan，0 句）

无。

## 七、两层口径提示（不判失败，供 cc 核）

- **composerRoute 判 plan 但聊天层 routeIntent≠task（15 句，含上面 1 句误判行）**：`PLAN_ACTION_RE` 比 `ACTION_RE` 多 吃饭/聚餐/去/回/带/见/评审/安排 等词。本批输入框分流不受影响（plan 直接进草案），但聊天兜底/两层一致性上存在口径差。

- 明天中午跟老张吃饭（routeIntent=chat）
- 这周末去趟医院（routeIntent=chat）
- 后天陪我妈去超市（routeIntent=chat）
- 今晚跟同事聚餐（routeIntent=chat）
- 周三下午去见客户（routeIntent=chat）
- 周日带娃去上钢琴课（routeIntent=chat）
- 明天去车管所换驾照（routeIntent=chat）
- 明天可能去不了（routeIntent=chat）
- 明天上午去银行办卡（routeIntent=chat）
- 后天记得给客户回邮件（routeIntent=chat）
- 周日上午陪孩子上钢琴课（routeIntent=chat）
- 明早七点半去机场（routeIntent=chat）
- 明天下午给张总回个电话（routeIntent=chat）
- 后天上午去车管所换驾照（routeIntent=chat）
- 下周四下午两点跟设计评审（routeIntent=chat）

- **完成识别侥幸命中（原因与语义不匹配）**：「钱已经转过去了」—— 侥幸：靠句尾"去了"命中（"转"不在 DONE_VERB，语义靠运气）

### 建议核对点（只记录、未改代码；供 cc 排期参考）

1. **P0 · doneStatement 未来计划假阳性 + 下游误标完成**：本批 4 句（月底之前把论文交了 / 过两天把水电费交了 / 周五下班前把周报交了 / 明天早上把药吃了）都因句尾"交了/吃了"被判完成。只读复现显示 `autoCompleteSpoken` 会把同名未完成任务直接标完成（见第九节）。建议在判定前排除未来时间标记（明天/后天/下周/月底/下班前/过两天/礼拜…），但保留"今天/昨天"（既有 `spoken-done` 用例要求「今天的会开完了」仍判完成）。
2. **P0/P1 · 口语时间词**：`下班`（单独）、`一会儿`、`过两天`、`礼拜X`、`这礼拜天` 不在 `PLAN_TIME_RE`。
3. **P1 · 口语动作词**：`视频`、`开个会`、`写完`、`定下来`、裸`取`、`上兴趣班`、`陪` 不在 `PLAN_ACTION_RE`。
4. **P1 · 口头完成识别**：`接回来/收到/扔/上完/打印出来/拿到/喝完` 等动词与「报告交了，放心吧」类句尾未进 `DONE_VERB`/`DONE_SET_RE`/`DONE_TAIL_RE`。
5. **P2 · 误判排除**：`还是`选择疑问、`可能…去不了`含糊陈述；「明天不用提醒我了」建议基于 `stripNegated` 后的串再做"时间+动作"兜底（别用原句）。

## 八、全量 90 句明细（期望 vs 实际）

### ① 40 句口语路由

| # | 句 | 现路由 | 原因码 | 现intent | 期望 | 判定 | 备注/疑似缺口 |
|---:|---|---|---|---|---|---|---|
| 1 | 明天中午跟老张吃饭 | plan | composer-time-action | chat | plan | PASS | 口语约饭：时间+吃饭 |
| 2 | 这周末去趟医院 | plan | composer-time-action | chat | plan | PASS | 时间+去医院 |
| 3 | 后天陪我妈去超市 | plan | composer-time-action | chat | plan | PASS | 时间+陪同办事 |
| 4 | 今晚跟同事聚餐 | plan | composer-time-action | chat | plan | PASS | 时间+聚餐 |
| 5 | 下周三交房租 | plan | composer-time-action | task | plan | PASS | 时间+交房租 |
| 6 | 周五前把方案发出去 | plan | composer-time-action | task | plan | PASS | 截止+发方案 |
| 7 | 晚上八点提醒我吃药 | plan | composer-command | task | plan | PASS | 显式提醒 |
| 8 | 记得带伞 | plan | composer-command | task | plan | PASS | 显式提醒（记得…） |
| 9 | 下班顺路买点菜 | chat | composer-chat | chat | plan | FAIL | 疑似缺口："下班"单独不在 PLAN_TIME_RE（只认 下班前/下班后） |
| 10 | 回头提醒我给物业打个电话 | plan | composer-command | task | plan | PASS | 显式提醒 |
| 11 | 明天帮我把快递取了 | chat | composer-chat | chat | plan | FAIL | 疑似缺口：动作表只有"取快递/取件…"，"把…取了"不命中 |
| 12 | 明天上午十点跟客户视频 | chat | composer-chat | chat | plan | FAIL | 疑似缺口：动作表无"视频"（只有 开会/会议） |
| 13 | 晚上八点开个会 | chat | composer-chat | chat | plan | FAIL | 疑似缺口：动作表是"开会"，"开个会"不命中 |
| 14 | 下周一早上九点面试 | plan | composer-time-action | task | plan | PASS | 时间+面试 |
| 15 | 周三下午去见客户 | plan | composer-time-action | chat | plan | PASS | 时间+见客户 |
| 16 | 周日带娃去上钢琴课 | plan | composer-time-action | chat | plan | PASS | 时间+上课 |
| 17 | 今晚十点前把报告写完 | chat | composer-chat | chat | plan | FAIL | 疑似缺口：动作表无"写"（有意留给文档规则，但本句确是要办的事） |
| 18 | 明天去车管所换驾照 | plan | composer-time-action | chat | plan | PASS | 时间+去办事 |
| 19 | 一会儿去趟超市 | chat | composer-chat | chat | plan | FAIL | 疑似缺口："一会儿"不在时间词表 |
| 20 | 过两天给张总回个电话 | chat | composer-chat | chat | plan | FAIL | 疑似缺口："过两天"不在时间词表 |
| 21 | 这礼拜天去爬山 | chat | composer-chat | chat | plan | FAIL | 疑似缺口："礼拜X"不在时间词表（只认 周X/周末） |
| 22 | 月底之前把论文交了 | chat | composer-done | chat | plan | FAIL | 疑似缺口：doneStatement 把未来计划误判成已完成（句尾"交了"） |
| 23 | 周六早上陪孩子上兴趣班 | chat | composer-chat | chat | plan | FAIL | 疑似缺口："上…课"不匹配"上兴趣班"；"陪"不在动作表 |
| 24 | 明天中午提醒我取快递 | plan | composer-command | task | plan | PASS | 显式提醒 |
| 25 | 帮我订一下明天中午的位子 | plan | composer-time-action | task | plan | PASS | 时间+订位子（请求代办） |
| 26 | 明天你有空吗 | chat | composer-question | chat | chat | PASS | 疑问（吗） |
| 27 | 周末要不要一起爬山 | chat | composer-question | chat | chat | PASS | 邀请疑问（要不要） |
| 28 | 明天中午吃什么好 | chat | composer-question | chat | chat | PASS | 疑问（什么） |
| 29 | 明天会不会下雨 | chat | composer-question | chat | chat | PASS | 疑问（会不会） |
| 30 | 今天好累啊 | chat | composer-emotion | chat | chat | PASS | 情绪 |
| 31 | 帮我看看明天穿什么 | chat | composer-delegate | chat | chat | PASS | 代问/咨询（帮我看看） |
| 32 | 谢谢啊，昨天多亏你 | chat | composer-thanks | chat | chat | PASS | 致谢 |
| 33 | 明天的会我不想去 | chat | composer-cancel | chat | chat | PASS | 不想去/取消类 |
| 34 | 明天可能去不了 | plan | composer-time-action | chat | chat | FAIL | 疑似缺口：时间+动作"去"命中 → plan（误判） |
| 35 | 明天上午开会还是下午开会 | plan | composer-time-action | task | chat | FAIL | 疑似缺口："还是"未进疑问口径 → plan（误判） |
| 36 | 明天不用提醒我了 | plan | composer-time-action | task | chat | FAIL | 疑似缺口：否定段被剥掉后，时间+动作"提醒"仍按原句命中 → plan（误判） |
| 37 | 明天开会要带什么材料 | chat | composer-question | chat | chat | PASS | 疑问（什么） |
| 38 | 明天我可能来不了 | chat | composer-chat | chat | chat | PASS | 含糊：不确定陈述 |
| 39 | 明天再说吧 | chat | composer-question | chat | chat | PASS | 口语拖延（吧） |
| 40 | 周末看情况吧 | chat | composer-question | chat | chat | PASS | 口语含糊（吧） |

### ② 30 句计划

| # | 句 | 现路由 | 原因码 | 现intent | 期望 | 判定 | 备注/疑似缺口 |
|---:|---|---|---|---|---|---|---|
| 1 | 下周三交房租 | plan | composer-time-action | task | plan | PASS | 时间+交房租 |
| 2 | 周五前把方案发出去 | plan | composer-time-action | task | plan | PASS | 截止+发方案 |
| 3 | 今晚8点提醒我吃药 | plan | composer-command | task | plan | PASS | 显式提醒 |
| 4 | 明天上午去银行办卡 | plan | composer-time-action | chat | plan | PASS | 时间+去办卡 |
| 5 | 后天记得给客户回邮件 | plan | composer-time-action | chat | plan | PASS | 时间+回邮件 |
| 6 | 下周一早上九点开会 | plan | composer-time-action | task | plan | PASS | 时间+开会 |
| 7 | 周三晚上七点健身 | plan | composer-time-action | task | plan | PASS | 时间+健身 |
| 8 | 周六带爸妈去体检 | plan | composer-time-action | task | plan | PASS | 时间+体检 |
| 9 | 明天下午三点面试 | plan | composer-time-action | task | plan | PASS | 时间+面试 |
| 10 | 今晚十点提醒我关热水器 | plan | composer-command | task | plan | PASS | 显式提醒 |
| 11 | 月底前把发票寄给财务 | plan | composer-time-action | task | plan | PASS | 截止+寄发票 |
| 12 | 下个月5号还房贷 | plan | composer-time-action | task | plan | PASS | 日期+还房贷 |
| 13 | 明天中午12点取快递 | plan | composer-time-action | task | plan | PASS | 时间+取快递 |
| 14 | 周日上午陪孩子上钢琴课 | plan | composer-time-action | chat | plan | PASS | 时间+上课 |
| 15 | 明早七点半去机场 | plan | composer-time-action | chat | plan | PASS | 时间+去机场 |
| 16 | 明天下午给张总回个电话 | plan | composer-time-action | chat | plan | PASS | 时间+回电话 |
| 17 | 提醒我每天晚上吃维生素 | plan | composer-command | task | plan | PASS | 显式提醒（重复） |
| 18 | 明天交物业费 | plan | composer-time-action | task | plan | PASS | 时间+交费 |
| 19 | 别忘了周末给猫打疫苗 | plan | composer-command | task | plan | PASS | 显式提醒（别忘了） |
| 20 | 下周二出差去上海 | plan | composer-time-action | task | plan | PASS | 时间+出差 |
| 21 | 明天早上8点叫我起床 | plan | composer-command | task | plan | PASS | 时间+叫我起床（闹钟） |
| 22 | 后天上午去车管所换驾照 | plan | composer-time-action | chat | plan | PASS | 时间+去办事 |
| 23 | 下周五之前把合同寄出去 | plan | composer-time-action | task | plan | PASS | 截止+寄合同 |
| 24 | 过两天把水电费交了 | chat | composer-done | chat | plan | FAIL | 疑似缺口："过两天"不在时间词表；且 doneStatement 把"交了"误判成已完成 |
| 25 | 下礼拜二去体检 | chat | composer-chat | chat | plan | FAIL | 疑似缺口："礼拜X"不在时间词表（只认 周X/周末） |
| 26 | 周五下班前把周报交了 | chat | composer-done | chat | plan | FAIL | 疑似缺口：doneStatement 把未来计划误判成已完成（句尾"交了"） |
| 27 | 下周四下午两点跟设计评审 | plan | composer-time-action | chat | plan | PASS | 时间+评审 |
| 28 | 下周四前把方案定下来 | chat | composer-chat | chat | plan | FAIL | 疑似缺口："定下来"不在动作表（"方案"也不在动作表） |
| 29 | 明天下班顺路把快递取了 | chat | composer-chat | chat | plan | FAIL | 疑似缺口："下班"不在时间词表；动作表无裸"取" |
| 30 | 明天早上把药吃了 | chat | composer-done | chat | plan | FAIL | 疑似缺口：doneStatement 把未来计划误判成已完成（句尾"吃了"） |

### ③ 20 句口头完成

| # | 句 | 现路由 | 原因码 | done | 现intent | 期望 | 判定 | 备注/疑似缺口 |
|---:|---|---|---|---:||---|---|---|---|
| 1 | 我把牛奶买了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：把+买+了 |
| 2 | 报告交了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：交+了 |
| 3 | 会开完了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：开+完+了 |
| 4 | 房租已经交了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：已经+交+了 |
| 5 | 我把方案发出去了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：把+方案+发+出去+了 |
| 6 | 药吃过了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：吃+过+了 |
| 7 | 面试去过了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：去+过+了 |
| 8 | 体检做完了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：做+完+了 |
| 9 | 我刚刚把报告发给老板了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：把+报告+发+给老板+了 |
| 10 | 我把报告交上去了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：把+报告+交+上去+了 |
| 11 | 钱已经转过去了 | chat | composer-done | true | chat | chat+done | PASS | 侥幸：靠句尾"去了"命中（"转"不在 DONE_VERB，语义靠运气） |
| 12 | 孩子接回来了 | chat | composer-chat | false | chat | chat+done | FAIL | 疑似缺口：DONE_VERB 无"接"；"回来了"尾缀不匹配 |
| 13 | 快递收到了 | chat | composer-chat | false | chat | chat+done | FAIL | 疑似缺口："收到"不是"收+了/收+好…"的可选尾缀组合 |
| 14 | 我把垃圾扔了 | chat | composer-chat | false | chat | chat+done | FAIL | 疑似缺口：DONE_SET_RE 动词集无"扔" |
| 15 | 课已经上完了 | chat | composer-chat | false | chat | chat+done | FAIL | 疑似缺口：DONE_VERB 无"上"；"完了"结尾不匹配 |
| 16 | 我把报告打印出来了 | chat | composer-chat | false | chat | chat+done | FAIL | 疑似缺口：DONE_SET_RE 动词集无"打印"；"出来了"不匹配 |
| 17 | 体检报告拿到了 | chat | composer-chat | false | chat | chat+done | FAIL | 疑似缺口：DONE_VERB 无"拿"；"到了"不匹配 |
| 18 | 报告交了，放心吧 | chat | composer-question | false | chat | chat+done | FAIL | 疑似缺口：句尾"吧"打断 DONE_TAIL_RE；逗号后半句 |
| 19 | 我把牛奶喝完了 | chat | composer-chat | false | chat | chat+done | FAIL | 疑似缺口：DONE_SET_RE 动词集无"喝" |
| 20 | 这事弄完了 | chat | composer-done | true | chat | chat+done | PASS | 口语完成：弄+完+了 |

## 九、附加只读复现：未来计划被误标完成（doneStatement 假阳性的下游影响）

- 调用链：`server/tomorrow/application/chat.js:43` 每轮先跑 `autoCompleteSpoken(actor, turn.text)` → `cardTaskSync.js:68` 用 `doneStatement(text)` 把关 → `spokenDoneMatch` 按任务名核心字匹配 → `completeTaskByName` 真调完成。
- 只读复现（假 list/change 注入，不落库、未改代码）：构造未完成任务「吃药 / 交论文 / 交周报」，分别说下列未来计划，结果都被判完成并调用 complete：
  - 「明天早上把药吃了」→ doneStatement=true，匹配「吃药」→ complete(t1)
  - 「月底之前把论文交了」→ doneStatement=true，匹配「交论文」→ complete(t2)
  - 「周五下班前把周报交了」→ doneStatement=true，匹配「交周报」→ complete(t3)
- 复现代码要点：

```js
const { autoCompleteSpoken } = await import('./server/tomorrow/application/cardTaskSync.js');
const tasks = [{ id: 't1', name: '吃药', status: 'succeeded', taskType: 'plan' }];
await autoCompleteSpoken('u', '明天早上把药吃了', { list: () => tasks, change: async () => ({ status: 200, body: {} }) });
// → { taskId: 't1', name: '吃药' }：任务被提前标完成
```

- 影响：A 类这 4 句不只是"该建任务没建"，聊天里还可能把已有同名任务提前标完成（任务页可撤回，但属于"还没办就说办完了"的反向动作）。

## 十、复现与环境

- 命令：`node evals/intent/composer-longtail.mjs`（Node v24.14.0，Windows）
- 生成本报告：`node evals/intent/composer-longtail.mjs --report C:/todaycap/longtail-regress.md`
- 只读：未修改 `server/tomorrow/intentRouter.js`、`server/tomorrow/rules.js` 或任何既有文件。

## 十一、局限（未验证/不覆盖）

- 本报告是**规则静态重放**，不代表真机、模型链路或 planner 拆句结果；期望值为人工口径（按"要办的事→plan，闲聊/疑问/完成→chat"），个别句存在口径可辩处（如「帮我订一下明天中午的位子」也可视为请求代办文档/工具）。
- 只覆盖 `composerRoute` / `routeIntent` / `doneStatement` 三个纯函数，不含前端 `wantsPlan` 断网兜底、`/api/tomorrow/intent` 路由端点、planner `rules.js` 拆句与确认卡流程。
- ③ 只验证"是否识别为完成"，未验证聊天层 `completeTaskByName` 的按名匹配与任务页联动（已有 `spoken-done.test.mjs` 覆盖）；第九节的 autoCompleteSpoken 复现即该链路的只读单测级复现。

## 十二、验收与提交状态（交付说明）

- **基线**：`master 7ba6538`（本次提交的父提交）。
- **独立提交**：`c335caf` —— `git show --stat c335caf` = `1 file changed, 344 insertions(+)`，只含新增 `evals/intent/composer-longtail.mjs`；未修改任何既有文件（含 `server/tomorrow/intentRouter.js`、`server/tomorrow/rules.js`）。
- **相关回归（意图路由/口头完成）**：`node --test server/tomorrow/audit-20261206.test.mjs server/tomorrow/intentRouter.test.mjs server/tomorrow/intentRouter.handoff.test.mjs server/tomorrow/spoken-done.test.mjs` → **27/27 PASS**（exit 0）。
- **全量测试**：`node scripts/run-p5.cjs` → **3202/3202 PASS，0 fail / 0 skipped / 0 todo**（exit 0，约 103s）。说明：跑在当前工作区（基线 7ba6538 + 本任务新增文件 + 另一任务未提交的 push 改动）；本任务新增的是纯 `.mjs` 数据/脚本文件，未被任何测试 import。
- **p5 清单校验**：`node scripts/run-p5.cjs --check` → 当前工作区 `384 files / 3202 cases` 通过（含另一任务新增用例）；基线 worktree 为 `384 files / 3199 cases` 通过。两处均未出现清单失配。
- **并行工作区说明**：同一工作区存在另一并行任务的未提交改动（`scripts/p5-manifest.json`、`server/tomorrow/push-due-reminder.test.mjs`、`server/tomorrow/pushGuardian.js`，非本任务写入）；本任务没有写、也没有提交这些文件，独立提交只含本任务文件。
- **局限补充**：另在 detached worktree（7ba6538 + 本文件）上跑过全量，因脱离仓库本地运行时环境出现 199 例环境性失败（如 `next/server` 的 `NextRequest is not a constructor`），不能作为基线结论，未采用；有效证据为上述原地全量跑。
