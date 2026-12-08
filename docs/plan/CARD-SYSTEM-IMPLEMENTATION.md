# 卡片功能实现说明（Tomorrow · 2026-12-05）

> 聚焦「卡片怎么实现」——协议、生成链、渲染、动作、反馈。依据 master 613ec54 代码。

## 一、卡片是什么

卡片 = 把业务结果（任务/简报/资讯/记忆）转成**可阅读、可操作、可反馈**的结构化界面。

三个职责：
1. **整理成结果**：用户不用从聊天里找任务、时间、摘要、来源。
2. **接到下一步**：继续提问、打开来源、进受支持的工具入口。
3. **让用户纠正**：有用 / 不感兴趣 / 需要调整 / 有问题。

> 关键边界：卡片是业务数据的**呈现**，不是另一套任务数据库；按钮出现 ≠ 动作已执行成功。

## 二、生成链路（业务先成立，再生成卡片）

```
聊天 / 采集 / 定时任务
   ↓
业务数据保存（任务、事实、简报）——这一步先成立
   ↓
Feed 判断与门禁（decide：是否展示、何时展示、完整或简要）
   ↓
业务卡片合同（标题/摘要/依据/来源/时间/动作）
   ↓
方言适配 + 五层 JSON 校验（结构/动作/资源限制）
   ↓
卡片 API 返回 { card, taskVersion }
   ↓
H5 宿主校验、渲染、接管动作
   ↓
反馈 / 纠正进入原业务服务
```

## 三、五层卡片（五个组成维度，不是五层后端）

| 层 | 负责 | 举例 |
|---|---|---|
| **块层** | 表达内容 | 文本、清单、时间轴、表格、进度、图表 |
| **容器层** | 组织位置 | row / col / grid 及有限嵌套 |
| **样式层** | 控制外观 | 主题（light/dark/auto）、强调色、密度、间距、圆角 |
| **动作层** | 声明交互意图 | chat.composer.fill / web.open / connector.navigate |
| **槽位层** | 给宿主留的动态入口 | 默认动作、更新时间；反馈由宿主关联目标处理 |

同一业务数据可组合出不同卡面，不必每种卡片写一套页面。

**支持的类型**：task / brief / news / weather / market / health / memory / insight（8 类）
**支持的图表**：折线 / 柱状 / 环形 / 仪表 / 堆叠 / 甘特 / 迷你趋势 / 路线 / 点阵（9 类）

> 支持某种卡片或图表，不代表系统已拥有对应数据（健康卡无真实记录不填虚构数据）。

## 四、卡片 API（当前唯一入口）

```http
POST /api/generate/v1/card
Content-Type: application/json
{"taskId":"任务ID"}
```

服务端 7 步：
1. 检查 `CARD_SCHEMA_V2` 是否开启
2. 校验登录身份、CSRF（Origin）、任务归属
3. 从该账号任务权威读真实 `task.version`
4. **重新读取服务端 Feed**（客户端传的内容不作可信依据）
5. 适配五层 JSON + 校验结构/动作/资源限制
6. 再读一次任务版本——生成期间变化 → **409**（避免混合版本）
7. 返回 `{ card, taskVersion }`，`Cache-Control: no-store`

**今日浏览回落**：部分今天相关、未到主动给出时间的任务也可供用户主动查看（`view=today`），卡片标"还没到时间"；**与主动推送资格分开**（push/proactive 不调 feed）。

## 五、渲染器（H5 宿主侧）

- **入口**：`renderEnvelope({card, taskVersion}, {hostSlots, hostContext})`
- **失败分层**：
  - 未知**结构/块/动作** → 整卡拒绝（fail-closed）+ unknown 记录
  - 未知**装饰样式** → 丢弃该属性、卡片照常渲染（fail-soft）
- **证据展示**：依据（basis）/ 来源（sources）/ 不确定性（uncertainty）——缺失不显示空块，不补假内容
- **反馈按钮**：禁用原因细分（缺 hostContext / 缺 taskVersion / 缺 taskId）+ 版本绑定
- **动作接管**：

| 动作 | 含义 | 不能误解成 |
|---|---|---|
| chat.composer.fill | 填入聊天输入框 | 已自动发送/已建任务 |
| web.open | 经 URL 校验打开网页 | 已执行网页业务操作 |
| connector.navigate | 请求宿主进连接器目标 | 连接器已授权/外部动作已完成 |

## 六、版本与哈希（各管什么）

| 标识 | 用途 |
|---|---|
| schemaVersion | 卡片 JSON 结构版本 |
| manifestVersion | 卡片清单协议版本 |
| 卡片 version | 卡片自身内容版本 |
| taskVersion | 任务权威版本（反馈绑定/冲突校验） |
| 产物 hash | 内容寻址（身份+完整性；**非授权凭证**） |

> 卡片 JSON 接口返回 ≠ 卡片已作为独立产物落盘；内容寻址存储由生成产物链负责，两者关联但不同层。

## 七、与 today 的差异

我们走**服务端生成声明式 JSON + H5 白名单渲染**：
- 不加载任意 React/TSX 或 today 原生卡片包
- 不接受自由 HTML/CSS/自定义 SVG（渲染器内部可用受控 SVG）
- 复杂计算由上游预先完成，卡片只负责展示
- 未知结构按契约拒绝，未知样式按修订契约丢弃属性保留卡片

**一句话**：一套参考 today 交互方式、适配 Tomorrow 业务的卡片协议与渲染系统——能承载丰富内容，但卡片背后的数据质量与业务闭环决定实际能力。

## 附：实现位置

| 部件 | 文件 |
|---|---|
| 五层契约 | server/tomorrow/judge/contract/CARD-SCHEMA.md |
| JSON 校验 | server/tomorrow/generate/schemaV2.js |
| 卡片 API | app/api/generate/v1/card/route.js |
| 生成服务 | server/tomorrow/generate/service.js |
| 方言适配 | server/tomorrow/generate/dialects.js |
| H5 渲染器 | public/card-v2-renderer.js |
| 预览页 | public/card-v2-preview.html |
