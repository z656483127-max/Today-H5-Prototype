# Issue20 report入口收口
基线36e7a46，分支gpt/report-entry。选择题第二方案：文档明确report按钮调用POST /api/tomorrow/manage。原因：旧rating/down无目标版本，不能静默升级举报语义；保留旧feedback兼容，唯一规范化report入口复用现有异步幂等管理链。调用字段、202轮询/重试、错误及撤回见docs/api/report-entry.md。
新增实际manage POST处理器组合测试：会话/owner task读面及SQLite事件投影替身，真实createManageService/反馈文件/decideTask。202后异步落反馈，同版本give_now→give_brief；目标换版本及revokeFeedback恢复。没有仅凭负样本写入就宣称收窄。全量2429/2429 exit0，专项1组合测试，架构13/13且既有24/35不增；无运行时变更，未改冻结反例/前端/聊天/主仓脏middleware。三轮复核：①比较两入口语义②实际选定处理器到判定链③全量及撤回/版本失配反证。
未真实HTTP/浏览器联调，前端尚未改report按钮；不是旧feedback路由新增report功能。DSH按文档改调用并实测。无部署/生产数据写入。原始全量输出同目录。
