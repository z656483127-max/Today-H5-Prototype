# Issue24 日期批次流交付
基线57ffe7a，分支gpt/feed-batches。新增API及application/feedBatches L4；现有feed/readModels只新增history选项，默认不变；测试挂p5TestFiles，架构两文件登记。未改旧Feed路由、聊天、前端或冻结反例。
三轮复审：①核对实际Feed50条窗口/候选准入链并选创建日，不猜执行日期②专项8/8覆盖跨日/分片无重复/owner游标/篡改/过期/变化409/空批单批/未登录与关闭404/北京时间零点，真实SQLite55条源读取验证历史不截50且旧feed前后相同；v2模式用实际presentTask和生成校验器③源版本与后取任务版本漂移拒绝409、全量最终2444/2444 exit0、架构13/13和24/35、diffcheck通过。
测试以源读面/会话替身覆盖分组和处理器；历史源读取使用真实SQLite，v2生产者实际函数。未做真实HTTP/浏览器渲染/候选生产队列大数据压测，不能宣称现场联合验收完成。原始全量同目录feed-batches-full-20261204.txt。由DSH合并后用已登录账号开FEED_BATCHES并分页，v2渲染需CARD_SCHEMA_V2也开启。
日期分片/游标续页/快照变化/独立开关/临时密钥多实例限制/O(N)成本均见docs/api/feed-batches.md。不持久化历史日报，不扩新存储引擎，不补假卡凑数。
保护store SHA256保持5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。无生产进程启停、部署或私人数据读取。
