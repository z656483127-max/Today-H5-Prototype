# Tomorrow 模块树与提供方接入

| 大项 | 模块与数据权威 | 当前交叉验收 |
|---|---|---|
| 1 功能 | 对话和整理、版本化补问、确认与任务、Feed、记忆与偏好 | Chat 到任务成果已在 Muse 展示入口走通。Feed、反馈和记忆已有后端 HTTP 证据 |
| 2 架构 | app/api/tomorrow → ownerRead → server/tomorrow → server/store；外部模型能力放 server/ports | API、服务、存储职责分开。SQLite 与单进程 JSON 通过确认事务回归 |
| 3 展示 | docs/archive/tomorrow-muse/tomorrow-muse.html（2026-12-11 归档，原 public/tomorrow-muse.html）、现有任务详情、语音输入与播放 | Muse 对话已接计划 API，原型其余区域仍按演示标记 |
| 4 运行链 | 文本或 ASR → 判断 → 分类 → 冻结 Run → 确认后写任务 → Worker → Feed/TTS → 反馈 | 现有规则闭环可用。ASR/TTS 已留路由，供应商适配与实测待接 |
| 5 判断核心 | rules、版本校验、确认门禁、feedbackDecision；真实 Planner 可经 plannerGateway 接入 | 规则负责最终校验与确认。模型输出只作为候选草案或回复 |

## Provider 契约

- DeepSeek：现有普通聊天使用服务端 REAL_MODEL_ENABLED、DEEPSEEK_API_KEY、DEEPSEEK_BASE_URL、DEEPSEEK_MODEL。计划接口默认使用 TOMORROW_PLANNER_MODE=rule。真实规划适配需注入现有 plannerGateway 并验证结构输出，避免把普通聊天已接线当作真实规划已接线。
- 听写：POST /api/tomorrow/voice/asr，用户会话 x-p5-session，请求体为原始音频，MIME 从录音得出，最大 8 MiB。响应 JSON 为 {ok:true,text}。服务端适配签名 ({audio,contentType,signal}) → {text}。转写回填到输入框，由用户发送。
- 朗读：POST /api/tomorrow/voice/tts，同一会话，请求 {text}，上限 2000 字符。适配签名 ({text,signal}) → {audio:Uint8Array,contentType}。成功返回音频二进制。
- TOMORROW_ASR_ENABLED 与 TOMORROW_TTS_ENABLED 独立，默认关闭。开启但没有适配函数时明确返回 503。供应商适配必须传递取消信号，密钥通过服务端环境变量注入。前端只使用同源路由。

## 验收顺序

1. 语音各做一次供应商级合成样本验收，核对真实格式、区域、模型或音色及错误码。
2. 中文录音 → ASR → 可编辑文字 → Chat 或草案 → 用户确认 → 同一 taskId 成果。
3. 选定回复 → TTS → 播放，校验音频 MIME。测试取消、超时、超长、未授权和无适配器。
4. 以同一 Run ID、草案版本及任务 ID 对照操作、状态和持久化。反馈仅在已验证的主题范围生效；全局关联更新单独验收。
