# 任务卡 · Muse（前端）· 一天收敛：UI 真机 Gate + 只修 Gate 红项（2026-12-14 当天）

**依据**：`docs/handover/收敛冲刺-一天版-20261214.md`；用户只有一天，**零新功能**、只做收敛与实打实 Gate。当前 master `598b3126`；3803 PID 4740；首屏现状：hero 62–130 → briefEntry 136–180 → TCK 钩子 186–368 → todayBatches 372 → 带豆包去洗澡 410–760（tabbar top 773）。
**边界**：只写 `scripts/beta-gate/ui-golden*.cjs`（新建目录）+ 必要时 `public/**` 的 Gate 红项修复；不改后端、不改测试/manifest（除非极必要并报 lead）；不部署、不写生产数据。只对 beta05 做**只读/本地交互**（展开/收起、开 ⋯ 菜单、点「问问明天」但**不发送**、不点会写库的动作）。
**交付（≤3 小时）**
1. 新建 `scripts/beta-gate/ui-golden.cjs`（Node + `C:/todaycap/wt-muse2/node_modules/playwright`，Edge 路径 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`；可 `--base http://127.0.0.1:<port>` 指向副本或 3803，默认 390×844；输出 JSON + 截图到 `--out`，退出码 0/1）。**复用/参考** `C:\todaycap\shots\muse-today-align-2-20261214` 与 lead 的 `pr36-*`/`pr35-*` 脚本经验（不要依赖它们）。真实登录 beta05（`#accountInput`/`#passwordInput`/`#loginPwdBtn`，跳过引导 `#obSkipAll/#obSkipWho/#obSkipFocus`），真实 UI，不 mock 正常路径。
2. 断言（详情见一天版 §2 Gate 1–3）：
   - **G1 首屏/真卡**：390×844 初始：topbar/hero/briefEntry/TCK/todayBatches 顺序；TCK hook 存在且 186–368 合理；`#todayBatchesList` 7/7 slot 可见、`v4TbBar` 不存在；首卡标题「带豆包去洗澡」、`card.top≥0` 且 **`card.bottom ≤ tabbar.top`**（当前 760 ≤ 773）；首卡 `.card-v2` computed：padding-left 22px/radius 18px/`::before` 4px `rgb(10,132,255)` left 0；`button.card-v2-action.is-primary` 数量=1、bg `rgb(0,113,227)`/白字/700；「问问明天」次按钮、反馈 ghost。截图 `gate-ui-firstscreen.png`。
   - **G2 交互**：真实首卡 ⋯ 菜单在视口内、4 项（回应这件事/有用/不感兴趣/反馈问题）均 `elementFromPoint` 命中 & inView；点外关闭；「问问明天」→ active page-chat、输入框含 `关于「带豆包去洗澡」（任务 task-mxni1e6k-bjt1）：`、**`#chatBody > *` 消息数前后相等**（不发送）；清空输入返回 today。TCK：「展开这张重点」→ slot 高度增（约 126→370）、`tck-expanded`、`tck-lead-open`、aria true、反馈/刷新/折叠可见；点「还有 1 张今日重点，点开看」→ open & cards=1；点「收起这张重点」→ 恢复钩子（actions/head/fold 隐藏）；brief 切长文案「展开」→ `brief-expanded`、clamp none、`scrollHeight<=clientHeight+2`、len≈225。
   - **G3 折叠/我的/断点**：`#tckHistory` inMore=false、6 details 全 closed、点击一个可开；todayMore label 不含往期且展开含 daily/discovery/context/silence/todayCards；我的页 6 组、旧 id missing []、review 折叠→展开→收起、通知中心可开；390/375/768/1280 × 5 tab = 20/20 overflow=0；768/1280 today 截图。0 pageerror / 0 非 session 4xx。
3. 若 Gate 抓到你范围内可小修的阻断（≤30 分钟/个）：只修 `public/**` 最小改动并重跑 Gate 绿；超出范围/大改 → 记录给 lead，不做。当前已知可能红项：若 390 某断言与现状不符先按实测报告；`tag 胶囊`不要求（beta05 task 卡无 `.card-v2-header`）；旧「来源/▶」元信息不改。
4. 回报：脚本路径 + 运行命令 + JSON/截图路径 + 各 Gate 通过/失败断言 + 修了什么/没修什么；不写长篇 README，Gate 输出即证据。
**不做**：新功能/开机钩子/新卡型/大重构（动作层/legacy 清理）/dashboard；不动后端；不写生产；不 deploy；不改首屏已验收顺序（TCK 上首屏+带豆包去洗澡完整是用户拍板的）。
