# V1 · R7.2 hotfix 快速复验（3856 · 新 build 18:24 重启后 · 2026-12-15 10:32–10:36 Asia/Shanghai）

> 实例：`http://127.0.0.1:3856`（18:32 实测 listener=pid 13060、health 200、uptime 454s→18:24 起）；data `D:\r3tmp\r72-global`；未重启服务、未动 3803。beta05 + 3 个临时新号（geo/360；仅写 r72-global/authn.sqlite）。只读产品。
> 证据：`qa-evidence/v1-r72-recheck.json`（全量快照）、`qa-evidence/recheck/recheck-arrange.docx` + `.txt`、`qa-evidence/_recheck-sum.txt`；截图 `qa-shots/v1-recheck/*.png`（19 张）；脚本 `D:\r3tmp\wt-ta-v1-walk\scripts\today-align\e2e\r72-recheck.cjs`。
> **结论：清单 6 项里 5 项通过（S1-01/S1-02/S1-04 文档/S1-03/S2-768/onboarding/feed/weather）；但「上一步」today-plan 回复仍有星期错（且另有一处指代错）→ 仍红，见 §1。** 未复验不在 hotfix 清单的 S1-05/S1-06 等（状态同 `v1-r72-global.md`）。

## 0. 结果速览

| 复验项 | 结果 | 关键实测 |
|---|---|---|
| S1-01 天气进 Today | **✅ 通过**（略有措辞差异） | 新号 geo 允许（34.3416,108.9398）→ 走完引导 → **`#heroDate` = 「12 月 15 日 · 星期二 · -1°C 小雪」**；Today 全文 `hasWeather=true`；刷新后仍在；localStorage `context.weather={ok:true,temp:-1,text:"小雪"}`。**不是仅引导行**。但 Today 仅在 hero 日期行追加 `· -1°C 小雪`（无单独「本地天气 X°C …」字样/无高低温/地点）；onboarding 行内也显示 `已定位 / -1°C 小雪`。 |
| S1-02 画像 m 编号 | **✅ 通过** | 记忆页「我对你的了解」`hitCount=0`（`（m\d+）` 0 处；2202 字）→ 文案「你叫周远，做产品经理，已经搬到西安；家里有一位父亲…」干净；`GET /api/tomorrow/memory/summary` 200 / 2302 字 / m-hits 0。 |
| S1-04 星期（整理今天的安排） | **✅ 文档通过 / ⚠️ 上一步 today-plan 仍红** | 文档 `12月15日 · 今天的安排.docx`（hash `O840nfIvfZrP…`，2953B，585 字）：**「2026年12月15日 周二」**、**「明天（12-16 周三）」**、12-18 周五 ✓ → 文档已修。**但「今天还有什么安排？」回复「明天周二有几件…」仍错（周一？不，应周三）**，且「前三件已经过期了」指代错（前文三件是未来 18/19/20 号；过期的是回电话/话费/报价）→ 见 §1。 |
| S1-03 周复盘 GA26 | **✅ 通过** | 新 build `weekly-review`（9862ms，回复 ~250 字）：`GA26/验收/测试会/界面测试会` 命中 **0**；内容改成「客户提案出了两版、周报模板一份、豆包洗澡照护清单/照护安排、今天的安排清单、两个可视化页面…过期：回电话/交话费/整理报价/睡觉…明天：季度报告最后一天、09:00 交房租、14:00 交方案、15:00 项目周会…」；无测试味。 |
| S2 768 任务页 | **✅ 通过** | 768×900：`innerW 768 / scrollW 768 / overflowX false`、越界元素 `bad=[]`；提示条「待处置共 15 件 · 未结 16 件 · 已办/已归档 3 件」仍在。截图 `A-tasks-768.png`。 |
| onboarding 390×844 | **✅ 通过（附 minor）** | `scrollW 390=innerW`、`scrollH 844=innerH` 无溢出；按钮高度：先逛逛/允许定位/开启通知/试试麦克风/先逛逛·都不开 均 **44px**，继续·认识一下 **50px**；按钮字号 12.5–15px；hint 12px、正文 12px；**唯一 <12：`ob-auto-fine` 11.5px**（“不用授权·只看设备当下的样子…”小字）→ minor。无文字横向裁切。截图 `B-onboarding-390.png`、`B-onboarding-390-full.png`。 |
| onboarding 360×640 | **⚠️ 基本通过（需内部滚动）** | `scrollW 360=innerW`（无横向溢出）、`doc scrollH 640`；`#obBody` 是内部滚动容器（scrollHeight 528 / clientHeight 275）；**从初始滚 253px 后 `#obPermMic` rect 379–423，elementFromPoint=obPermMic（可点、不被 CTA 遮）**；主 CTA「继续·认识一下→」(528–578) 与「先逛逛·都不开也能用」(586–630) 在首屏可见；**首屏只露出「位置」行上半，通知/麦克风需滚动 `#obBody` 才看到**；无横向裁切/无文字被裁。`ob-auto-fine` 11.5px。截图 `C-onboarding-360x640.png` / `-bottom.png`（window 滚动无效，本来就不滚） / `-inner-scrolled.png`（内滚后 mic 完整可见）。 |
| 通知权限被撤 | **✅ 不谎报「已开」（附 minor）** | `Notification.permission=denied` 时，我的→通知与提醒显示「订阅推送 **浏览器已拒绝通知权限——去浏览器设置里允许通知后重试。** 订阅」；没有「已开/已订阅」；`granted` 状态下也没出现“已开”文案。⚠️ 但同段仍有「**正在推：判断结果、早报、到期提醒。**」——权限 denied 时这句略误导（S2 文案，指开关意图）。注：Playwright `grantPermissions(['notifications'])` 在 headless 未生效（permission 仍 denied），**未能真实验「granted→撤销」切换**；只验证了 denied 展示诚实。 |
| feed 批次翻页 | **✅ 通过** | `GET /api/tomorrow/feed/batches?limit=5` 200 → 3 batches + `nextCursor=GU-B4qBXP…`、`hasMore`；带 cursor 第二页 200 → 3 batches + 新 nextCursor。 |
| 天气 | **✅ 通过** | `GET /api/tomorrow/weather?lat=34.34&lon=108.94` 200 `{ok:true,temp:-1,code:71,text:"小雪",cached:false}`；首查即成功（本轮无 failed）。 |

## 1. ⚠️ 仍红（新发现）：today-plan「今天还有什么安排？」回复星期错 + 指代错

- **复现**：beta05（390×844）→ 对话发「**今天还有什么安排？**」（6854ms）→ 回复原文：
  > 今天没看到有到期的事。 **明天周二**有几件：09:00 交房租、季度报告最后一天、15:00 项目周会。 再往后这周还有：18 号提案、19 号带豆包洗澡、20 号取快递。 **前三件已经过期了**，还能补：给客户回电话（过期 6 天）、交话费（过期 7 天）、整理报价（过期 6 天）。话费和报价可能已经办了，还办没办？回我一句，我就标上。 固定安排：今晚 7 点拳击，周四晚上羽毛球。
- **两处错**：
  1. **「明天周二」→ 应为周三**（今天 12-15 周二，明天 12-16 周三；同会话下一步生成的 arrange 文档已正确写「明天（12-16 周三）」，Today 页也写 12 月 15 日·星期二）。这是“上一步”没被本次星期校正覆盖/模型自造。
  2. **「前三件已经过期了」指代错**：前一句的“三件”是 18 号提案 / 19 号洗澡 / 20 号取快递（都是未来），真正过期的是回电话/交话费/整理报价。
- **判定**：**S1（内容错/星期错仍在“上一步” today-plan 回复）**。建议把星期校正/模板应用到 today-plan 的自由文本回复（或把「前三件」改成「另外三件」）。截图 `qa-shots/v1-recheck/A-today-plan.png`；原文 `qa-evidence/v1-r72-recheck.json` `checks.todayPlan.reply`。
- 其余：`organize` 文档已正确（见 §0）；`weekly-review` 无星期/GA26 问题；`organize` 回复无星期错。

## 2. 其他 minor（S2，不阻断）

1. **360×640 onboarding 首屏只露「位置」行顶部**，通知/麦克风要内滚 `#obBody`（可滚、不遮、可点）；主 CTA 在首屏可见。若要“一屏看全三样”，360 需再压缩垂直间距。390×844 一屏齐全。
2. `ob-auto-fine` 字号 **11.5px**（<12，其余 hint 12 / 按钮 12.5–15 / 主 CTA 15）。
3. 通知 denied 文案同段出现「正在推：判断结果、早报、到期提醒。」（S2 文案歧义）。
4. Today 天气只在 hero 日期行追加「· -1°C 小雪」；无“本地天气 X°C”整句/高低温/地点。若产品口径要「本地天气 X°C …」需补；实质已上 Today。
5. 本轮未复验（不在此次 hotfix 清单）：S1-05 内部提案表缺行、S1-06 旧照护清单周五、S2-02 客户版草稿、S2-03 机器后缀、S2-04 旧 QA 聊天等 —— 状态同 `v1-r72-global.md`。

## 3. 证据/截图索引

- 快照 JSON：`D:\r3tmp\r72-qa\qa-evidence\v1-r72-recheck.json`（`checks.memoryUi / tasks768 / todayPlan / organize / organizeDoc / weeklyReview / notify* / geoOnb / geoToday / geoStorage / geoTodayAfterReload / onb390Metrics / onb360Metrics`）。
- 文档：`qa-evidence/recheck/recheck-arrange.docx`（+ `.txt` 抽取；`2026年12月15日 周二`、`明天（12-16 周三）`）；下载 URL hash `O840nfIvfZrPARBzLEAhp57fOjw-1heLehg9pL3f6yC5cdYWXphsTe24XtLwvMu9`。
- 截图（`qa-shots/v1-recheck/`）：`A-today-plan.png`（仍红）、`A-organize.png`、`A-weekly-review.png`、`A-memory-390.png`、`A-tasks-768.png`、`A-mine-notify-granted.png`、`A-mine-notify-revoked.png`、`A-beta-onboarding-390.png`、`B-onboarding-390.png`、`B-onboarding-390-geo-allowed.png`、`B-today-weather-390.png`、`B-today-weather-390-reload.png`、`C-onboarding-360x640.png`、`C-onboarding-360x640-inner-scrolled.png`、`C-onboarding-360x640-full.png`。
- 全部实测时间：10:32–10:36（`v1-r72-recheck.json` `at`=02:32:04Z，`finishedAt`=02:34:28Z；360 内滚补测 02:37Z 左右）。
