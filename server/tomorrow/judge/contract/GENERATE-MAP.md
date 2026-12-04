# 生成层契约（GENERATE-MAP v1）

> 阶段：树形七阶段 ④生成（H5 轻刀版：内容寻址产物层，不写 TSX 编译链）。先定契约，再实现，不接生产。
> 依据：PIPELINE-4 阶段4（batches+widgets 内容寻址）与 3.2（分类路由表）、TODAY-MASTER §4.1（卡片硬核设计 ①③ 机制）、TCK-ENGINE-SPEC §2（SHA-384 base64url 即 URL 即缓存键）。
> 铁律：生成层只产**声明式 JSON 卡片 + 文档字节**，不产代码；产物 hash = URL = 缓存键，**同内容同产物**（幂等）。

## 一、产物模型（两类，全白名单）

| 产物 | 形状 | 渲染 |
|---|---|---|
| **JSON 卡片** | `{object:'card', schemaVersion:1, kind, title, summary, blocks[], actions[]}` | H5 白名单块渲染器（本层只产出，不渲染） |
| **文档产物** | docx/xlsx/pptx/pdf 二进制 | 复用 `documents/*` 四格式渲染器 |

**白名单块（6 种，定稿即冻结；未知类型整体拒绝）**：

```
text     {type:'text', text}                                text ≤ 2000 字
list     {type:'list', items:[]}                            items ≤ 12
kv       {type:'kv', items:[{k,v}]}                         items ≤ 16
timeline {type:'timeline', items:[{at, text}]}              items ≤ 24；at 无法解析 → null + unknown 登记
progress {type:'progress', label, current, total, unit?}    current ≥ 0；total > 0 或 null（未知总量）
grid     {type:'grid', columns:[] ≤ 8, rows:[] ≤ 40}
```

超限 → 拒绝（不静默截断）；`at` 解析失败 → null + unknown（同采集层口径，不填当前时间）。

**动作描述符**（对齐 manifest v3 slots.actions，宿主渲染按钮，卡片不自发网络）：
`{id, label, action, payload, variant, color}`；action 名白名单：`chat.composer.fill` / `web.open`（材料实测仅此二值；未知 action 名 → 拒绝整卡）。

## 二、内容寻址（SHA-384 = URL = 缓存键）

```
hash = base64url(SHA-384(canonicalJson(产物内容)))        → 64 字符，无 padding
（与 TCK widget-bff contentHash 同函数同编码；Node 侧 digest('base64url')）
```

1. **canonicalJson**：键递归排序 + UTF-8 归一 + 无尾随换行；数字拒绝 NaN/Infinity。哈希输入只认 canonical 序列化，**不认插入顺序**（字段顺序差异不得改变 hash，否则破坏幂等）。
2. **hash 即 URL 即缓存键**：`GET /api/generate/v1/artifacts/[hash]`；响应 `Cache-Control: public, max-age=31536000, immutable`。
3. **同内容同产物**：重复生成 → 重算同 hash → 返回已有产物 `{alreadyExists:true}`，不新增文件、不覆盖。
4. **假值拒绝**：hash 不匹配 `/^[A-Za-z0-9_-]{64}$/` 一律拒绝。现状 `pipeline/generate.js`、`pipeline/judge.js` 的 `bundle.hash: 'local_…'/'judged_…'` 是演示假值，不得进产物存储。

## 三、产物存储（专用目录 + 元数据）

```
server/tomorrow/generate/artifacts/<hash>/payload.<ext>   原始字节（不可变；临时文件 + 原子改名落盘）
server/tomorrow/generate/artifacts/<hash>/meta.json       元数据
```

**元数据（必填 6 + 派生 3）**：

```
必填：owner · source · kind · hash · createdAt · turnId
  owner     归属人（actor）
  source    生成入口标识（'documents.render' / 'generate.card' / 'briefs.generate'）
  kind      分类层 8 类之一；文档产物记来源条目 kind，无来源 → 'unknown'（允许，不参与模板选择）
  hash      SHA-384 base64url（与文件名一致，冗余防篡改）
  createdAt 调用方显式 nowMs → ISO 8601 UTC 毫秒串；缺失/非法 → 拒绝（不 Date.now() 兜底）
  turnId    chat 轮次（格式 /^[A-Za-z0-9._-]{1,64}$/）；非对话生成（夜间简报）→ null（允许，不伪造）
派生：mime · filename · bytes（由 payload 派生，不独立填写）
```

读取时重算 hash 与 meta.hash 不一致 → 视为损坏 → fail-closed（不返回内容）。

## 四、下载/预览契约（GPT documentArtifacts 思路）

每个产物对外只暴露一个信封：

```
{ downloadUrl, previewUrl, mime, filename, bytes }
```

| 类型 | 规则 |
|---|---|
| **downloadUrl（恒有）** | `GET /api/generate/v1/artifacts/[hash]?dl=1` → `Content-Disposition: attachment; filename*=UTF-8''…`（文件名复用 documents 的净化规则，禁止路径分隔/引号注入） |
| **previewUrl（受控白名单）** | 仅：`application/pdf` · `image/png` · `image/jpeg` · `text/plain` · `text/markdown` · `application/json`（卡片，由 H5 渲染器渲染） |
| **Office 三格式** | docx/xlsx/pptx → 下载-only，`previewUrl=null`（浏览器不能安全渲染 OOXML） |
| **未列白名单 MIME** | 下载-only，Content-Type 一律 `application/octet-stream`（不 inline、不猜测） |

## 五、与分类层的关系（kind → 模板选择）

卡片 kind 的唯一合法来源 = 分类层 `labels.kind`（8 类）；生成层**不重新分类、不改标签**。模板只决定**块配方**（用什么块、块序），不决定文案。

| kind | 默认块配方 | 依据 |
|---|---|---|
| weather | text + kv | 实测 weather 卡数值+提示（B） |
| brief | text + list | 晨报要点列表（B） |
| news | text + list | 新闻摘要条目（B） |
| market | kv + progress | 行情数值+涨跌（B） |
| health | timeline + progress | 指标时间线+周报（B） |
| task | text + list + progress | 任务进度+下一步（B） |
| memory | text + kv | 记忆条目（B） |
| insight | text | 结论式标题+理由（B） |
| **unknown** | **fail-closed（不生成，进待确认）**；仅 `GENERATE_USE_DEFAULT=1` 时降级 default 模板（纯 text 块） | 铁律：不猜（同分类层） |

## 六、与现有模块的关系（防双轨）

| 现有 | 现状 | 处理 |
|---|---|---|
| pipeline/generate.js、pipeline/judge.js | S2 演示批卡，`bundle.hash` 假值 | 本批不改；采用阶段换真实 SHA-384 并指向产物 URL |
| documents/service.js（四格式） | 即时渲染、不落盘、无寻址 | 复用为文档产物渲染器；本层补 hash+落盘+预览路由，不改其清洗/限制 |
| fourHashes.js | SHA-256 hex 留痕链（记录层） | **与产物 SHA-384 不同层不同目的，不得互代**（见反例 6） |
| classify/index.js | 8 kind 标签来源 | 产物 kind 直接消费；unknown → fail-closed |
| presentation/feed*.js | feed 呈现（presentCardContract v1 已存在，不合并） | 采用阶段由 widget.bundle.hash 指到产物 URL；本批不接 |

## 七、unknown / 失败规则

```
· kind unknown → 不生成卡片（fail-closed 进待确认）；GENERATE_USE_DEFAULT=1 时降级 default 模板（显式开关，默认关）
· 块类型不在白名单 → 整体拒绝 + unknownBlocks 登记（不静默丢弃、不降级渲染）
· 块内容超限 → 拒绝（不截断）
· 动作 action 名不在白名单 → 拒绝整卡
· 生成器抛错/渲染失败 → {ok:false, code, message}，绝不产出半成品（对齐 documents 错误语义）
· createdAt 缺失/非法 → 拒绝（不用当前时间补缺）
· hash 校验失败 → fail-closed（不返回内容）
· 禁止 value||'default' 兜底吞 unknown（同判断/分类层教训）
```

## 八、反例（必须覆盖）

1. 假值 hash（`local_…` / `judged_…` / 空值）不得入库——只认 64 字符 base64url
2. 同内容必须同 hash：字段顺序/空白差异不得改变 hash（只认 canonicalJson）；重复生成不新增文件（幂等）
3. Office 三格式不得给 previewUrl（下载-only）；未列白名单 MIME 不得 inline
4. kind unknown 不得生成卡片（fail-closed 待确认）；default 模板仅 GENERATE_USE_DEFAULT=1 时可用
5. 未知块类型不静默丢弃、不降级渲染 → 整体拒绝 + unknownBlocks 登记
6. SHA-256 四哈希（留痕）与产物 SHA-384（寻址）不得混用替代；createdAt 不 Date.now() 兜底

## 九、验收（旁路阶段）

```
① 白名单块 schema 校验（6 块全过 + 未知拒绝 + 超限拒绝）
② SHA-384 幂等（canonical 序列化 + 重算校验 + 假值拒绝 + 重复生成不新增）
③ 产物目录 + 元数据落盘（必填 6 字段，createdAt 显式时钟）
④ 下载/预览白名单路由（Office 下载-only；pdf/图片预览；未知 MIME octet-stream）
⑤ kind→模板表 8+1 全测（unknown fail-closed / GENERATE_USE_DEFAULT 开关）
⑥ 反例 6 条全绿
⑦ GENERATE_BYPASS=1 默认关（行为零变化）
```

## 十、实现形态（先旁路）

```
放置：server/tomorrow/generate/（新模块：blocks.js / hash.js / store.js / templates.js / service.js）
输入：{labels:{kind,…}, payload, owner, source, turnId, nowMs}
输出：{ok, artifact:{hash, bytes, mime, filename, downloadUrl, previewUrl}, meta, alreadyExists}
     或 {ok:false, code, message}
复用：documents/*（四格式渲染，不新建渲染器）
开关：GENERATE_BYPASS=1 默认关（行为零变化）；GENERATE_USE_DEFAULT=1 默认关（unknown 才降级）
```


---

## 八、偏差裁定（DSH 2026-12-04，rev2）

GPT 实现与契约的 2 处偏差，DSH 裁定【接受实现、以本节为准】：

1. **产物缓存策略**：契约原写"公共永久缓存（immutable）"→ 裁定改为
   **owner 隔离目录 + private, no-store**。
   理由：安全优先——防止同浏览器切换账号后复用他人旧内容；内测规模缓存收益可忽略。
2. **产物目录结构**：契约原写"全局 hash 目录"→ 裁定改为 **owner 子目录**。
   理由：同上（隔离优先）；hash 仍作子目录内文件名（同 owner 同内容幂等不破坏）。
3. 其他条款不变（JSON 卡片六块/kind 配方/SHA-384 寻址/下载鉴权/旁路默认关）。
