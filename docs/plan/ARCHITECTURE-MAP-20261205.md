# Tomorrow 完整架构图集（2026-12-05 · master 613ec54）

> 每板块一张详细图 + 底部全局关联汇总。✅=已验证 🟡=待验 ❌=缺口

---

## 0️⃣ Agent 协作架构（当前实际）

```
                          ┌─────────────┐
                          │   用户（主控裁定）  │
                          └──────┬──────┘
                    ┌────────────┴─────────────┐
                    │   DSH Lead（收口唯一入口）  │
                    │  merge/部署/验证/推GitHub   │
                    └──────┬────────────────────┘
        ┌──────────┬───────┼───────────────┬──────────────┐
        ▼          ▼       ▼               ▼              ▼
 ┌──────────┐ ┌─────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐
 │内部多agent│ │  GPT    │ │ Muse(真)  │ │ Playwright│ │ lead自己  │
 │写域隔离   │ │(无余额时│ │用户转发   │ │真实浏览器 │ │(修小活/   │
 │并行执行   │ │ 由我代) │ │任务卡     │ │验收       │ │收口脚本) │
 │修复/验证/ │ │规划/后端 │ │前端PR#25  │ │三档/变异  │ │          │
 │交付报告   │ │写域建议  │ │26/任务B  │ │           │ │          │
 └──────────┘ └─────────┘ └──────────┘ └──────────┘ └──────────┘
  写域规则：不碰 server/冻结反例/他人文件；pre-commit 钩子真拦截
```

---

## 1️⃣ 记忆板块（两段契约，重点）

```
聊天文本
  │ chat/admission.js → extractFacts 抽取
  ▼
【候选库】extract-pending.json {version:1, pending:33条}
  │ 每条 {id, actor, text, type:fact, scope, subject, certainty}
  │ ✅ chat 写入正常 · GET /api/tomorrow/extract 可见
  ▼
【确认】graduate / insight candidates ack / extract 确认操作
  │ ⚠️ 未确认=候选，UI 只能说"待确认"，不能说"已记住"
  ▼
【正式库】memory.json {version, facts:27条, histories, nightlyRuns}
  │ 每条 {factId, actor, text, scope}
  │ ✅ GET /api/tomorrow/memory 读回 18 条（含"柯基叫豆包"等）
  ├─→ 【画像】profiles（用户事实画像）
  │      └─→ 回喂判断层：judge/storeContext.js withStoreProfile → decide 上下文
  │          🟡 待验：持续产出 / 依据变更及时撤下
  └─→ 【检索】新会话引用（chat 上下文注入）
         🟡 待验：AI 后续对话真实引用已确认记忆

隔离：全程 actor(owner_id) 过滤，B 账号不可见 ✅（已验）
删除/更正：memory/[id] DELETE 受 requireMemoryEdit 保护（批次A S2 修复）
```

---

## 2️⃣ 数据库板块（双轨 + 各表）

```
┌─ JSON 轨道（STORE_DATA_DIR=C:\todaycap\view-data）───────────────┐
│ app.db.json        业务数据（JSON 后端主文件）                    │
│ memory.json        {version, facts, histories, nightlyRuns}      │
│ extract-pending.json {version, pending[]}（候选）                 │
│ calendar.json / convos.json / dynamics-state.json / ...          │
│ brief-schedule.json 早晚简报 job 幂等（lastRunDay）               │
│ artifacts/        产物（S4 后统一 STORE_DATA_DIR/artifacts）      │
│ app.sqlite         836KB ← SQLite 主库（见下）                    │
└───────────────────────────────────────────────────────────────────┘

┌─ SQLite 轨道（app.sqlite · 48 表）───────────────────────────────┐
│ tasks          id/name/due_at/version/updated_at/owner_id/status │
│                ✅版本权威：内容变+1；心跳读取不推进；同值不+1      │
│ owner_preferences  管理偏好（CAS expectedVersion/Hash）           │
│ task_events / task_attempts                                      │
│ eventJournal   采集事件（Event 信封落库）                          │
│ （authn 会话/计费/反馈/… 共 48 表）                                │
└───────────────────────────────────────────────────────────────────┘

关系：SQLite 主（生产）+ JSON 只读降级（STORE_BACKEND=json 时）
  · JSON tasks version 已补（批次A 对齐推进契约）
  · JSON 管理写入保留 503 边界（不支持就明说，不假装成功）
```

---

## 3️⃣ Feed / 批次流板块（今日页主链）

```
tasks（69条：queued 新任务 + plan 有结果任务）
  │ readFeedInputs
  │   ├─ 默认(推送语义): plan 且有 result.title
  │   └─ 浏览 view=today: plan 即可（✅本轮放宽 queued 可见）
  ▼
brake 审查（通知刹车/屏蔽/禁提规则）
  ▼
readJudgedFeed → decideFeed → decideTask → judgeWithState
  │ decision: give_now / give_brief / defer / drop（skip 映射）
  │ 判定依据：显式指令→wake→defer→done→judge4(时机窗/重要度/容量)
  ▼
prepareDelivery
  │ ├─ 默认: 只 give_now/give_brief 且 !suppressed → feed 推送
  │ └─ view=today: 保留全部今天相关（decision 如实标记）
  ▼
feedBatches（分组 dayKey → 稳定 batchId=day-YYYY-MM-DD）
  │ [今天] 5张 / [更早] 2张 ✅
  ▼
今日页批次流（renderEnvelope 渲染五层卡片）
  └─ 卡片 API POST /api/generate/v1/card {taskId} → {card, taskVersion}
     默认 feed 找不到 → 回落 view=today（标"还没到时间"）
     ✅ 投递隔离：push/proactive 不调 readTodayFeed（浏览≠推送）
```

---

## 4️⃣ 判断 / 分类板块

```
【判断②】
输入(任务+上下文) → decide.js
  ├─ 显式指令（drop/wake/defer/done）→ 直接裁决
  ├─ 时机窗 windowOf（dueAt vs now）→ timing
  └─ judge4（重要度/容量/状态 规则评分）→ verdict keep/reform/defer/drop
  ▼
feed 决策 → 卡片/推送候选
  🟡 质量未证明：种子集自洽≠理解用户；JUDGE_IMPORTANCE_V2 开关默认关
  🟡 画像回喂（withStoreProfile）已接入 decide 上下文，闭环待验

【分类③】两套职责分离
  A. 聊天意图路由 intentRouter.js ✅（规则：task/memory/document/chat+歧义反问）
  B. 四轴分类 classify/index.js ❌（classifyItem 完全不读 text →
     真实文本轴级 9.6%、已知轴 0/123——无裸文本推断能力）
  → 需上游标签生产者+独立评估达标后才采用
```

---

## 5️⃣ 生成 / 产物板块

```
generateArtifact → 四格式文档（docx/xlsx/pptx/html 零依赖生成器）
  ├─ SHA-384 内容寻址 + owner 隔离 ✅
  ├─ 受控下载（artifacts route 先鉴权、no-store）✅
  ├─ 卡片 JSON schemaV2（五层：块/容器/样式/动作/槽位）✅
  └─ public/downloads 写入已清 ✅（chat 可视化走 persistChatArtifact）

⚠️ 五入口五种开关语义（待统一）：
  documents 门控 / chat 文档强制开 / chat visual 无开关 /
  artifacts GET chat.* 恒可读 / card v2 无落盘 HTTP 入口
⚠️ 产物无 TTL（仅 purge 覆盖产物目录）
```

---

## 6️⃣ 管理 / 反馈板块

```
MANAGE_BYPASS=0 → 404（设计）
MANAGE_BYPASS=1（🟡开态待实测）→
  偏好 capabilities/briefs（CAS expectedVersion/Hash + 202 异步）
  反馈 useful/not_interested/adjust/report
    report = 对象级收窄（该目标该版本呈现/自动投递收窄）
  撤回/删除 → 影响后续行为（🟡待开态验证）
  GET 操作状态 → "已生效/已受理"（不假装成功）
```

---

## 7️⃣ 采集板块

```
14 来源注册表 → probeH5Sources 探测（只读）
  → Event 信封 → recordEvent → eventJournal（SQLite）✅
  → Sample/Document 仅信封（不落 journal）
去重：identityKey 派生 eventId + ON CONFLICT DO NOTHING ✅
⚠️ UTC 日界（h5Sources.js toISOString 取日）→ 0-8点条目算"昨天" ❗
⚠️ 探测吞错显示 active+0（无记录 vs 读取失败不区分）❗
⚠️ MCP 真实账号清单不可用（loader 恒抛"无已核实清单"）
```

---

## 8️⃣ 呈现板块

```
card-v2-renderer.js（86KB 五层渲染器）
  ├─ renderCard / renderEnvelope（{card, taskVersion} 信封）
  ├─ fail-soft 样式值 / fail-closed 结构 ✅
  ├─ evidence 三区块（依据/来源/不确定性）✅
  ├─ 反馈按钮（manage API + 版本绑定 + 禁用原因细分）✅
  └─ chart 9 kind / 主题对称 / 三档响应式 ✅
今日页 tomorrow.html：批次流嵌入（今天/昨天/更早）+ 快捷入口 ✅
管理页 manage.html / 批次流页 batch-feed.html / 采集三页 / 预览页 ✅
```

---

## 9️⃣ 主动服务板块

```
站内收件箱 /api/tomorrow/proactive/inbox ✅（tomorrow.html:5691 消费）
推送：供应商接收 vs 设备收到 → 🟡真机未验（用户暂缓）
日历：站内日程闭环 vs 写系统日历 → 🟡分开未验
语音：voice-bridge 8091 → 🟡近期稳定性未核实
```

---

## 🔟 身份 / 计费 / 运维板块

```
鉴权 authn（会话/CSRF/限流计失败）✅
会话管理 / owner 隔离 ✅
计费核对（billingLedger LOCK_REASONS 8 值）✅
部署版本检查（release.cjs 7 开关+storage+scheduling）✅
测试门禁（p5 清单完整性 2604 锚 + pre-commit 钩子）✅
🟡 待补：备份恢复演练 / 失败告警 / 回滚流程 / 长时间运行
```

---

# 🌐 底部 · 全局关联汇总图

```
                           用户（H5 公网 https://7608c63a.r16.cpolar.top）
                                        │
          ┌─────────────────────────────┼─────────────────────────────┐
          ▼                             ▼                             ▼
     今日页(呈现⑦)                   聊天(入口)                    我的(管理⑥)
   批次流[今天/更早]              intentRouter(③A)               偏好CAS/反馈
          │                             │                             │
          │                    ┌────────┼────────┐                    │
          │                    ▼        ▼        ▼                    │
          │               task_create memory  document                │
          │                    │        │        │                    │
          │                    ▼        ▼        ▼                    │
          │              【存储⑤】SQLite tasks │ generateArtifact(④)  │
          │                 (version权威)  ▼      SHA-384产物          │
          │                     extract-pending(候选)                  │
          │                           │                               │
          │                     确认 graduate                          │
          │                           ▼                               │
          │                     memory.json(正式facts)                 │
          │                           │                               │
          │                    画像 profiles                          │
          │                      │  ▲                               │
          ▼                      ▼  │                               ▼
   【判断② decide】◄──────── storeContext 回喂 ◄─────────── 偏好/反馈⑥
          │
          ▼
   decision give_now/give_brief/defer/drop
          │
          ├──(推送语义)──► feed ──► 【主动服务⑨】inbox/推送(🟡真机)
          │
          └──(浏览view=today)──► feedBatches 分组 ──► 今日页批次流(⑦)
                                      │
                                      ▼
                              卡片API {card, taskVersion}
                                      │
                                      ▼
                             renderEnvelope 渲染 ──► 用户看到卡片
                                      │
                                      ▼
                              反馈按钮 ──► 管理⑥ ──► 影响下次判定②（回喂闭环）

横向底座：
【采集①】14源→journal ──(🟡待接入判定)──► 判断②
【运维🔟】鉴权/门禁/release 全程护栏
【Agent 0️⃣】DSH lead 收口 + 多agent/GPT/Muse 协作
```

---

## 关键风险清单（交叉验证确认，待修）

```
❗① 采集 UTC 日界 → 统一业务时区（北京时间）
❗② task/calendar 探测吞错 active+0 → 区分"无记录"/"读取失败"
❗③ PROGRESS.md 落后于代码 → 更新
🟡④ 五入口产物开关语义统一
🟡⑤ 产物 TTL
🟡⑥ 记忆确认→引用闭环真机验
🟡⑦ 管理开态（MANAGE_BYPASS=1）实测
🟡⑧ 判断/分类独立评估+采用
🟡⑨ 推送/日历/语音真机
```
