<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>L5d · Schema 绑定尝试与业务域分布</title>

</head>

<header>
# L5d · Schema 绑定尝试与业务域分布

2657 个数据模型对象归类 + 与 141 条 API 路径的绑定实验结果

生成 2026-11-26 01:27:08 CST
结论 域级可归，接口级不可确证
证据等级 A（代码提取）+ B（推断）

</header>

#### 先说结论，不绕

「API 路径 ↔ 具体 schema」的精确绑定，用现有材料做不出高置信度结果。

原因不是方法不对，是材料缺一个必要环节：api-client 运行时不做 schema 校验，zod 是编译期类型产物，运行时被剥离。两者之间原本的绑定关系在编译时就被抹掉了。

可做的是域级归类：把 2657 个对象按业务域分组，再把 141 条路径按域分组。域对域有把握，点到点没有。

2,657数据模型对象
1,891唯一字段名
590可归域（22%）
2,067未归类（78%）
141API 路径
68有匹配（48%）

## 01绑定实验：做了什么，得到什么

### 1.1 方法

```
① 为每个 object 收集全部字段名（含嵌套，最深 10 层）
② 建立 20 个业务域的关键词表（强特征 + 弱特征两级）
③ 对每条 API 路径，从路径段提取所属域
④ 对该域的每个 object，按字段命中打分
⑤ 取 top-3 作为候选
```

### 1.2 结果

| 指标 | 值 | 说明 | 

| 参与匹配的 API | 141 | 排除 `/_next` 静态 | 

| 有强匹配（score≥20） | 68（48%） | 域内找到候选 | 

| 高置信（score≥40） | 1（0.7%） | 几乎不可用 | 

| 无匹配 | 73（52%） | 路径域不在词表，或对象无特征 | 

### 1.3 唯一的高置信样本

```
POST /v1/recording-notes/{recordingId}/share-link
  → obj@186105   score 46
  命中字段: fileId, versionId, mimeType, path, transcript

// 合理：录音分享要生成文件，所以同时有录音和文件的字段
```

### 1.4 为什么成功率这么低——三个原因，都是材料的

#### ① 字段名高度通用化

```
高频字段（前 10）:
  id (463x) · message (345x) · data (320x) · code (310x)
  status (305x) · success (279x) · source (228x)
  type (202x) · title (187x) · hasMore (177x)
```

这些字段出现在几乎所有对象里，不携带任何域信息。真正的指纹字段（如 `amountMicroUsd`）出现次数大多只有 1-3 次。

#### ② 2657 个对象里，大量是内部系统

识别出至少三类非 C 端业务的对象：

| 类别 | 对象数 | 指纹字段 | 

| 内部 QA / 评测 | 70 | `evalCaseId` `baselineRunId` `regressionRunId` `pendingTriage` `badCaseDecision` | 

| 审核 / 修订 | 40 | `suggestionRevisionId` `finalRevisionId` `reviewRequired` `overrideActor` | 

| 推送判断 | 18 | `router` `assessments` `evidences` `actOutcome` `quarantineCode` | 

这是一份完整的内部工程治理 schema，不只是一份 C 端 API spec。

#### ③ zod 文件是按 spec 顺序生成的，不是按接口分组

对象位置（`pos`）从 72 到 300 万，线性递增。这说明它是一次性从 OpenAPI spec 展开的扁平列表，没有保留「哪个接口用哪个 schema」的层级。

## 02业务域分布（可用的部分）

这是实验的副产物，但比绑定本身更有实用价值：它告诉你这 2657 个对象覆盖了哪些业务面。

| 业务域 | 对象数 | 占比 | 指纹字段 | 

| 连接器 | 115 |  | `connectorId` `oauthStatus` `authMethod` `scopes` | 

| 文件 | 86 |  | `fileId` `versionId` `shareLink` `mimeType` | 

| 内部 QA / 评测 | 70 |  | `evalCaseId` `baselineRunId` `badCaseDecision` | 

| 卡片 | 70 |  | `cardId` `dataRevision` `bundleHash` `slots` | 

| 任务 / Agent | 46 |  | `taskId` `agentname` `subagent_type` `chatNextStep` | 

| 审核 / 修订 | 40 |  | `suggestionRevisionId` `reviewRequired` | 

| 定价 | 36 |  | `amountMicroUsd` `quotaWindowId` `accessPhase` | 

| 反馈 | 30 |  | `helpfulness` `factualAccuracy` `timing` | 

| 设备 | 26 |  | `deviceId` `capabilityId` | 

| 推送判断 | 18 |  | `router` `evidences` `actOutcome` | 

| 录音 | 18 |  | `recordingId` `transcript` `segmentBatch` | 

| 今日页 / 简报 | 17 |  | `briefId` `batchId` `edition` | 

| 引导 | 6 |  | `onboardingStep` `fastFetch` | 

| 记忆 | 3 |  | `memoryId` `aboutUser` `agentCharacter` | 

| 技能 | 3 |  | `skillName` `skillManifest` | 

| 浏览器 | 3 |  | `browserSession` `wsTicket` | 

| 增长 | 3 |  | `invitationCode` `cheerId` | 

| 未归类 | 2,067 |  | 无强特征字段 | 

两点解读：

① 健康域 0 个——健康 6 条接口的 schema 没有可识别指纹。这和 L3 发现的「健康有 283 条文案」不匹配，说明健康接口的 schema 命名极度通用。

② 记忆只有 3 个对象——但记忆是核心功能。说明记忆接口的 schema 也是通用命名（`file_text` / `old_str` / `new_str` 这类操作参数），不带 `memory` 前缀。

## 03正确的绑定路径（不是现在这条）

#### 如果要做接口级绑定，唯一可行的方法是运行时抓取

```
启动客户端 → 拦截 HTTPS 流量 → 记录 (method, path, requestBody, responseBody)
→ 用 responseBody 的字段集合去匹配 2657 个 object
→ field 完全一致即为确证绑定
```

但这条路当前走不通：L6 已确认客户端用 `--disable-features=NetworkServiceSandbox,LocalNetworkAccessChecks` + Electron 层硬编码 proxy bypass，所有 HTTP(S) 代理失效。老二当时 `mitmdump` 抓不到东西就是这个原因。

### 3.1 三条替代路径，按可行性排

| 路径 | 可行性 | 产出 | 

| A. 从 `packages_api-client` 的 360 KB chunk 里找函数级绑定 | 中 | 如果 generator 把 path 和 schema 放在同一个函数里，能直接读出来 | 

| B. 用模块特征表反查 | 中高 | 102 个模块带 API 路径，从这些模块提取它们引用的 zod 符号 | 

| C. 运行时抓包 | 低（代理被封） | 需要绕过 NetworkServiceSandbox | 

#### A 和 B 是下一步该做的

B 尤其有希望：我们已经知道哪个模块调用哪条 API（`module_features.tsv`），只要看那个模块里 `a.i()` 引用了哪些模块，再查那些模块是不是 schema 定义，就能建立「API → schema」的间接绑定。

## 04这一轮的其他产出

| 产出 | 内容 | 状态 | 

| 1.26.0 双包全解 | app.asar 1,892 文件 / 39.62 MB · prod.asar 3,932 文件 / 59.06 MB · 零失败 | ✅ | 

| 路由依赖树 | 128 路由 → 每个的 chunk 列表 + 主模块 ID | ✅ | 

| 模块特征表 | 2,755 模块 · 102 带 API 路径 · 386 带事件名 | ✅ | 

| 三层调用链实证 | 客户端 240830 → BFF 156313 → 服务端 | ✅ | 

| 工程规格书 | 17 章 / 292 行表格 / 60 KB | ✅ | 

| Schema 接口级绑定 | — | ❌ 材料限制 | 

## 05数据文件

| 文件 | 内容 | 

| `api_schema_bind.tsv` | 141 条 API × top-3 候选对象 + 分数 + 命中字段 | 

| `route_chunks.tsv` | 128 路由 → chunk 依赖 + 主模块 ID | 

| `module_features.tsv` | 2755 模块的 API / 事件 / i18n key / 导出符号 | 

| `chunk_graph.tsv` | 987 chunk 的定义模块集与引用模块集 | 

| `field_freq.txt` | 1891 个唯一字段名的频次分布 | 

| `classify_objs.txt` | 2657 对象的业务域归类结果 | 

| `unpack_1260.txt` | 1.26.0 解包记录 | 

<footer>
L5d · Schema 绑定尝试与业务域分布｜2026-11-26 01:27:08 CST

零安装 · 零 C 盘写入 · 纯 Node 内置模块

本册只记录结构，不做评价。失败也记录。

</footer>

</body>
</html>