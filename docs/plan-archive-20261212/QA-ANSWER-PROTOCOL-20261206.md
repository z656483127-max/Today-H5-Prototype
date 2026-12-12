# QA 卡答案回传协议（任务 11b · cc 定协议，DSH 实现）

> 2026-12-06 · 对齐 Today L5 §08 与 TCK-FEATURE-SPEC 第七节。
> 硬约束：**对话消息键集冻结 `{id, role, text, ts, seq}` 不动**（ds-wire-e1）；结构化答案另存"提问-答复记录"，用 askId 关联。

## 一、链路（七刀对位）

```
AI 调 ask_user（结构化参数）
 → 判断：askUser.js 规范化（L2，纯函数，不写盘）
 → 管理：对话应用服务生成 askId、落"提问记录 pending"（L4 → askStore L3）
 → 呈现：SSE clarify.asks 带 askId → public/qa/qa-card.js 渲染
 → 用户点选/多选/填"其他"/跳过
 → ① 可读文本照旧作为一条用户消息发出（消息键不变）
   ② 结构化答案 POST /api/tomorrow/asks/{askId}/answer（带 ①的 messageId）
 → 存储：askStore 记 answered/skipped
 → 下一轮：对话上下文读"已答提问"给 AI；TCK 采集源读"已答/跳过/过期"当卡片素材
```

## 二、提问结构（askUser 规范化输出，v2）

```js
{
  askId: 'ask_<16 位十六进制>',          // 服务端生成，AI 不提供
  version: 2,
  questions: [                           // 1–3 题；多于 1 题 = 分页
    {
      qid: 'q1',                         // 题内唯一，服务端按顺序生成 q1..q3
      type: 'select' | 'multi' | 'text' | 'time',
      title: '想几点提醒你？',            // ≤300 字
      options: [{ id, label, description? }],   // select/multi：2–10 项；text/time：[]
      allowOther: true,                  // 永远 true（Today 规格），"其他"自填 ≤500 字
      otherMaxLength: 500,
    },
  ],
  skipLabel: '跳过',                      // 永远可跳过
  collects: 'object'|'content'|'cadence'|'time'|'timezone'|'condition'|null,  // 可选，映射到我们的六缺件槽位
}
```

**向后兼容**：旧入参 `{question, options, allowFreeText}` → 规范化成 1 题 `select`（无选项时为 `text`）。旧前端 `renderClarifyAsks` 读 `ask.question/options` 的字段在过渡期照旧输出（`question = questions[0].title`，`options = questions[0].options`），新组件上线后删。

`ask_user` 工具参数同步扩展：`questions: [{title, type, options}]`（1–3），旧 `question/options` 继续接受。

## 三、提问-答复记录（askStore，存储 L3）

文件：`STORE_DATA_DIR/asks.json`（env `TOMORROW_ASKS_PATH` 可覆盖，登记 env-registry），原子写 + 文件锁，损坏 fail-closed。

```js
{
  askId, actor, conversationId,
  ask: { ...第二节结构 },
  status: 'pending' | 'answered' | 'skipped' | 'expired',
  createdAt, answeredAt: null,
  messageId: null,                         // 关联的那条用户消息 id（可读文本）
  answers: [                               // status=answered 时
    { qid, optionIds: ['…'], other: '…' | null, text: '…' | null, time: 'ISO' | null },
  ],
}
```

- **只有 pending 能答**；同内容重复提交 = 幂等 200；不同内容再提交 = 409 `ask.already_answered`。
- **过期**：pending 超过 7 天读取时视为 `expired`（不写盘，读时计算）。
- **归属**：askId 不属于本人 → 404（不泄露存在性）。
- 每人保留最近 200 条，超出按 createdAt 清最旧的。

## 四、答复接口

`POST /api/tomorrow/asks/{askId}/answer`（ownerWriteSession，写限流）

请求：
```js
{ skipped: false, messageId: 'm_xxx', answers: [{ qid: 'q1', optionIds: ['morning'], other: null }] }
// 跳过：{ skipped: true, messageId?: 'm_xxx' }
```

校验（服务端对照存储里的 ask，不信前端）：
| 规则 | 失败码 |
|---|---|
| qid 必须属于该 ask；每题最多一条答案 | 400 `ask.invalid_answer` |
| `select`：optionIds 0–1 个；`multi`：0–N 个；id 必须在该题 options 里 | 400 |
| `other` ≤500 字；`text` ≤500 字；`time` 必须是合法 ISO | 400 |
| 每题至少有 optionIds / other / text / time 之一（未答的题可以不出现 = 部分作答） | 400 |
| 全部题都没答且 skipped=false | 400 |
| messageId 若给出必须是 `validMessageKey` 格式（不校验存在，避免和消息写入抢顺序） | 400 |

响应：`200 {ok:true, status:'answered'|'skipped'}`。

`GET /api/tomorrow/asks?conversationId=…` → 该会话最近 20 条提问记录（前端刷新后恢复卡片状态：已答的卡显示"已回答"，pending 的仍可答）。

## 五、AI 怎么读

1. **对话上下文**（chat/context，L3 读 askStore）：本会话最近 5 条 answered/skipped 提问，拼一段系统提示：
   `用户已回答你的提问：「想几点提醒你？」→ 早上（选项）；补充：周末不要。` 跳过的写 `用户跳过了：「…」，不要再追问同一件事`。
   只注入 askStore 内容，不改消息本身。
2. **TCK 卡片素材**（采集刀新增 `collect/facts/ask.js`，DSH 加源）：
   - answered → Fact `kind:'qa_answer'`，text = 问题 + 答案（"提了已解决"，一般不再出卡，除非结论变了）；
   - skipped / expired → Fact `kind:'qa_unanswered'`（"提了没解决"的强信号，选题 prompt 已有这一类）。

## 六、前端（public/qa/qa-card.js，独立文件）

- 1 题直接显示，2–3 题分页（上一题/下一题，最后一页"提交"）；每题下方永远有"其他"输入框（≤500 字计数）；底部永远有"跳过"。
- 提交时：先拼可读文本（例："想几点提醒你？早上；其他：周末不要"）走现有发送流程拿到 messageId，再 POST answer。answer 失败不影响对话（只 console 记录 + 卡片显示"已发送，结构化记录失败"）。
- 已答 / 跳过 / 过期的卡变只读并显示状态；刷新后用 GET 恢复。
- tomorrow.html 只替换 `renderClarifyAsks` 的调用点（钩子，计入行数门）。

## 七、测试清单（DSH 实现时一并写）

1. 规范化：旧入参兼容；1–3 题；2–10 选项；allowOther 恒真；超限报错。
2. askStore：pending→answered；幂等重复；不同内容 409；越权 404；7 天过期读为 expired；损坏 fail-closed；200 条上限。
3. 接口：五类校验失败各一例；跳过；部分作答。
4. **冻结**：提交答案后消息存储里该条用户消息键集仍为 `{id,role,text,ts,seq}`（复用 ds-wire-e1 断言）。
5. 上下文注入：answered/skipped 两种提示文案出现在发给模型的 messages 里。
6. 采集源：answered / skipped / expired → 对应 kind。

## 八、分层登记（archtest）

| 文件 | 层 |
|---|---|
| `application/askUser.js`（已有，规范化扩展） | L2（既有例外） |
| `askStore.js` | L3 |
| `application/asks.js`（answer/list 编排） | L4 |
| `app/api/tomorrow/asks/[askId]/answer/route.js`、`app/api/tomorrow/asks/route.js` | L5 |
| `collect/facts/ask.js` | L4 |

开关：`QA_CARD_V2=1` 才启用新结构与接口（关 = 旧行为不变、接口 404）。
