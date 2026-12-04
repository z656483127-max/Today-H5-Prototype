# Issue6 五源计数交付
基线99e99ed，分支gpt/h5-source-counts。
写域：collect/h5Sources.js（原L4不变）、新增h5-source-counts.test.mjs、package.json挂载、本报告及原始输出。管理实现未开工。
chat：账号conversation清单+main，messageStore分页50读完；memory：现有memory store账号快照，排除denied/过期；voice：已确认语音记录；file：owner生成产物目录+readArtifact校验，仅已落盘生成产物，不能称全部上传附件；mcp：未核实owner级真实清单，0+unavailable+note，fixtures不冒充真实连接。设备占位每访问1条改为0+说明，避免虚增。todayTotal纳入所有实计源。
COLLECT_TYPES非1不访问输入或读面；开态按原UTC今日窗口计数，不改task/calendar既有200限制。本批不修它们历史局限。lastCollectedAt取可核实最新记录时间，并非新采集动作证据。未来时间不计数。
三轮复审：①核对现有读面、owner与分页②替身反例验证五源日期/未来过滤/失败诚实输出③全量2381/2381 exit0，架构13/13，跨级24/35，diffcheck通过。专项3/3；日期为替身样本，真实账号非空多页消息/上传文件/供应商MCP和真实HTTP未实测，不宣称全五源已完成真实供应商联调。
主仓受保护store SHA256保持5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。前端/聊天/冻结反例不改，生产未重启。DSH收口需验证状态API与源页面读取。
