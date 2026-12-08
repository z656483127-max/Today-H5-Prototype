# GPT交付：离线旁路评估底座加固

日期：2026-12-04。分支 `gpt/judge-features-fix`；按用户明确指定从 `master 76dcddf387527368e24ef353c6b363f01a2e3f4f` 开始。
本批不接生产裁决，不修改聊天、前端、prompts、冻结ds-*或原31例JSON及标签。主仓随后新增的Muse文档不在本批写域，合并由DSH收口。

## 结果

- `node scripts/run-p5.cjs`：**2333/2333，fail 0，exit 0**。
- `node --test server/tomorrow/judge/features/*.test.mjs`：**38/38**，含27个新增基础设施/复审回归测试项。
- dependencies/p0/fiveLayers三组架构：**13/13**；`fiveLayers.mjs --target 40`仍 **24/40、35/56**，无新增跨级边。
- 原holdout.json字节SHA256不变：`76ac3780f1184d238839f7eae73ef7eff6f65f0eb6c6029c49061f9cea8598e5`。
- 主仓store.json SHA256不变：`5e8839c8ccff09382b9771447fc6445d48a2b826ef5287e3cbf9eade9eebea71`。
- DSH的产品回归13条本批未运行：未启停、构建或操作3803；没有读真实用户快照或调用模型。

## 改动与接线

|写域|最终改动|
|---|---|
|judge/features/semantics.js|唯一五语义实现；固定时钟贯穿；来源basis与理由reasons分离；64hex规范依赖指纹；unknown、否定/混合立场、证据形状/新鲜度、新颖性覆盖/比较哈希规则|
|judge/features/semantics.mjs|删除源码副本，不再依赖人工同步|
|judge/features/snapshot.js（新）|纯适配调用方快照，不读库；读取result.evidence并解析引用；owner校验；复用现有dueOf解析器并显式传基准，修复epoch=0墙上时间回退；记录时区|
|judge/features/compare.js|完整并集计数；严格枚举归一；分别计算两策略混淆矩阵；新增/缺失/无标签不静默丢弃；独立形态变化；模拟回调参数隔离|
|judge/features/bypassRunner.mjs|CLI真实入口；FEATURE_BYPASS默认关；专用临时输出根、拒绝覆盖/输入同路径/目录符号链接；排他硬链接原子发布；固定clock报告；可计算调用方提供的策略输出对照|
|judge/features/legacyBenchmark.js（新）|原集逐项评估与两项已批准差异表，差异不伪装成正确|
|judge/features/holdout.test.mjs|只更新非冻结评估器，验证原文件哈希和准确的差异报告；不改JSON/标签|
|judge/features/semantics.test.mjs|跨账号重复测试补上明确的当前contentHash，保留原断言意图；缺哈希另有新增unknown反例|
|judge/features/review-regressions.json（新）|实现前建立的复审已见反例集，期望未为适配实现改动；属于修复回归集，非盲测留出集|
|judge/features/evaluation-foundation.test.mjs（新）|27个新增测试项，覆盖反例、指标、进程CLI、安全输出、时间、真实形状、证据/快照隔离|
|judge/contract/五件文档|整理为单一rev3正文；区分生产现状、当前旁路和未来采用；消除旧正文与附录矛盾|
|package.json、archtest/fiveLayers.mjs|挂新增测试；纯特征/对照/适配登记L2，离线I/O运行器L3，跨级边不增|

归层：CLI(L3)→特征/快照/比较(L2)；快照适配复用证据规范化(L3)与日期解析(L1)，都是相邻依赖。未新增HTTP入口或生产调度。

## 三轮复审及失败轮留证

1. 实现前：新增19项测试在旧实现上实跑 **17红、2绿**，冻结已见反例，再修复，原始输出 `review-red.txt`。
2. 接缝复核：再次新增4条边界反例（缺比较时钟、对象证据跨owner、否定重要性、epoch=0相对时间），修复前 **4红**，见 `review2-red.txt`；修复后通过。
3. 系统复核：补引用索引对齐、回调不能修改调用方快照、时区重放拒绝；真实子进程CLI生成并解析报告，默认关/安全输出/排他写验证；再跑专项、全量、架构、禁写域diff和原文件哈希。

所有原始输出位于 [evidence目录](2026-12-04-judge-features-fix-evidence/)。`full-tests-final.txt`是最终全量；早期轮次保留，不以早期结果替代最终结果。

## 用户批准的旧集差异（必须如实读）

原31例共有33个字段期望。新语义结果为 **29/31例精确一致、31/33字段一致、2项已批准契约差异、0项未说明差异**：

|ID|冻结旧期望|新语义|原因|
|---|---|---|---|
|ho-017|duplicate|unknown|没有当前contentHash，无法证明相同|
|ho-019|first_seen|unknown|只有历史行，缺完整窗口覆盖声明|

本批并没有通过改标签让31例全绿；`holdout.test.mjs`明确输出并验证这两项差异，并验证原JSON完整哈希。全量绿表示实现及差异报告符合已批准的新契约，不表示旧31例所有期望都满足。

这31例参与过原开发校准；新复审反例也已被看到。两者均不得包装成独立准确率提升证明。真正用于采用决策的独立盲测集仍需DSH另行标注冻结，本批没有虚构这一结论。

## 实际CLI链路与复跑

运行输入和输出见 `cli-input.json` / `cli-report.json`，均为虚构数据。
该演示比较3条预置策略输出：旧策略错误2、新策略错误1、双方一起判错1、改善1、形态变化1；错误不会因“双方一样错”消失。

```powershell
$env:FEATURE_BYPASS='1'
node server/tomorrow/judge/features/bypassRunner.mjs --tasks docs/deliveries/2026-12-04-judge-features-fix-evidence/cli-input.json --out "$env:TEMP/tomorrow-feature-eval/unique-run/report.json"
```

每次使用新的输出文件名，既有文件不可覆盖。输入含owner/nowMs；也可以通过--owner/--now-ms显式传入。FEATURE_BYPASS未设或不等于1时不读快照、不写输出。

**报告能力边界**：CLI计算真实特征，并能比较调用方提供且冻结的baseline/candidate输出；它不读取生产主链，也不暗中执行新策略。没有两组策略输出时明确标features_only_no_adoption_claim。`metrics.complete`仅表示比较数据完整，不是采用批准。

## 重要语义与剩余限制

- unknown的重要性不贡献升降；模拟importance未知时保留基线。现有judge4/decide及所有imp生产分支本批未改，不能宣称已完成生产unknown采用。
- 特征urgency明确是绝对截止/滚动24h版本，不再谎称与生产windowOf的日历档位完全等同。相对时间复用dueOf；报告记录运行时区，显式timeZone不一致拒绝运行。跨机器重放优先使用绝对截止或匹配TZ。
- snapshot输入owner来自调用者，不替代生产鉴权；原始证据owner若显式不一致拒绝。缺owner/object或无法在sourceText定位的引用不伪造。
- provided表示有有效形状且未过期的证据记录，不代表现实为真；人工claim元数据样例也不等于完成原文溯源。索引错位已补测。
- novelty的first_seen依赖调用方诚实提供完整历史覆盖。哈希变化仅变化线索，不证明语义新颖。缺哈希/覆盖、未来记录、冲突最新版本均不猜成已知。
- 各特征有完整输入依赖指纹和规则/时间绑定；本批未建设生产特征库、持久化复用校验器或线上回滚器。
- 模型调用0、无费用度量成绩；不给“准确率提高”或“达到Today”的结论。
- 文件输出隔离防止意外覆盖和普通符号链接路径；不将其宣称为能抵御拥有本机文件系统控制权的并发恶意进程的沙箱。

## DSH收口建议

审分支diff（重点两个旧标签差异、单一实现、对照统计）→跑38专项/全量2333→架构13及24/35→产品回归13→合并部署。
本批不需要开启任何生产采用开关。下一单元可由DSH提供独立冻结评估集和明确候选策略真值表，再用这个底座出离线对照报告；通过后再另行批准生产采用写域。

## Git跨平台检出补核

主仓core.autocrlf=true，原holdout工作树是CRLF，Git blob是LF。已核对Git blob/LF摘要为`df90cef492aa64dfbf974a355561bda01ded3d75df2e9c0789e946df53076478`，Windows原工作树摘要仍为`76ac3780f1184d238839f7eae73ef7eff6f65f0eb6c6029c49061f9cea8598e5`；源文件未改。冻结测试以LF规范化摘要校验，防止GitHub/Linux检出时误报原集变化；没有放松标签或JSON内容校验。

最终复核另补一项先红后绿边界：失效的矛盾证据不能继续作为当前冲突依据，统一返回to_verify。expiry-red.txt记录新增反例首次失败；最终专项38/38、全量2333/2333均已在此修复后重跑。

日志入库说明：为保持git diff --check通过，文本捕获仅规范换行及行尾空格，未修改断言、错误或计数；规范化策略与摘要见log-normalization.json。
