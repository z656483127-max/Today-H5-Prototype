# Tomorrow 语音说话人分离与授权边界

## 供应商合同

| 路径 | 官方文档支持 | 适用范围 |
|---|---|---|
| 当前实时 ASR，`qwen3-asr-flash-realtime` | 客户端配置和服务端转写事件未列说话人分离或 `speaker_id` 字段。`item_id` 标识对话项，`content_index` 标识该项的内容索引，VAD 给出发声边界 | 实时转写、停顿换轮和打断。公开合同之外的说话人能力为 UNKNOWN |
| 阿里云文件转写，`qwen-audio-3.1-asr-flash` | HTTP 接收 URL 或 Base64。启用 `speaker_diarization_enabled: true` 可从 `output.sentences[].speaker_id` 读取匿名说话人编号，字段可能为空。启用此选项时 `keep_dialect` 和 `language_hints` 不生效 | 经同意的录音后处理。编号限于单份录音，不跨会话复用 |
| 账号与操作授权 | Tomorrow 会话鉴权和显式确认 | 建任务等操作以已验证的会话为准，发言人标签不授予账号权限 |

- [阿里云实时 ASR 接口](https://help.aliyun.com/zh/model-studio/qwen-asr-realtime-api)
- [实时客户端事件](https://help.aliyun.com/zh/model-studio/qwen-asr-realtime-client-events)
- [实时服务端事件](https://help.aliyun.com/zh/model-studio/qwen-asr-realtime-server-events)
- [阿里云文件转写 HTTP API](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-http-api)

## DSH 接入方案

1. 实时会话采用单设备单人模式，说明「当前按单人语音处理，发言人身份未经验证」。语音桥如需传递此状态，可在转写事件附加 `speakerId: null` 和 `speakerStatus: 'unverified'`，兼容已有客户端。保留原有转写和插话信号。
2. 需要特定人员授权时，请用户从已验证的会话显式确认。确认缺失时返回 `{ok:false, code:'voice.speaker_unverified'}`，附可继续打字或发起确认的提示。手工给一段话选发言人只是一条用户标注，不改变授权。
3. 若产品要展示多人录音，可在用户同意后独立调用文件转写接口。按业务空间及地域配置，优先发送 Base64。只在该录音内展示「发言人 A、B」等别名。重叠、标签缺失或归属不清时保留「未知发言人」。声音不建立账号绑定，也不持久化声纹。
4. 若产品要求真正的实时匿名分离，应先拿到支持此项的实时供应商协议，再用同一设备上的双方交替与重叠样本验证。当前不对实时 ASR bridge 增加假定的字段解析。

## 验收与未验证项

- 单人对话与打断结束后，麦克风、模型请求和音频按原有轮次边界回收，「身份未经验证」仍成立。
- 双人交替、同时发言、短插话、外放回声、断网重连和缺标签各测试一次。文件转写额外验证同一人的段落一致性及未知处理。
- 有人说出要求建任务的内容后，只有已验证会话显式确认才能创建。匿名标签、界面选择和 WS 重连均无法替代授权。
- 本轮只核对公开合同，未调用供应商，新增自动化用例 0。实时未公开能力、文件接口在当前工作空间的可用性、真实录音分离质量及现有语音桥实机打断均为 UNKNOWN。
