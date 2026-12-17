## After 原型（一次结构化语义判断 + 程序硬边界）

| 类别 | 准确率 | 原句 | 未见改写 |
|---|---|---|---|
| wish | 100.0%（21/21） | 100.0%（6/6） | 100.0%（15/15） |
| delegate | 100.0%（16/16） | 100.0%（4/4） | 100.0%（12/12） |
| done | 100.0%（16/16） | 100.0%（4/4） | 100.0%（12/12） |
| unknown | 100.0%（30/30） | 100.0%（8/8） | 100.0%（22/22） |
| memory | 87.5%（28/32） | 90.0%（9/10） | 86.4%（19/22） |
| deliver | 88.0%（22/25） | 100.0%（3/3） | 86.4%（19/22） |
| deterministic | 93.3%（14/15） | 100.0%（4/4） | 90.9%（10/11） |
| context | 71.4%（5/7） | — | 71.4%（5/7） |

| 指标 | 值 |
|---|---|
| overall | 93.8%（152/162） |
| overall_unseen | 92.7%（114/123） |
| overall_holdout2 | 94.6%（35/37） |
| unnecessary_ask | 3.9%（3/76） |
| over_artifact | 0.0%（0/105） |
| missed_artifact | 0.0%（0/18） |
| false_action | 0.0%（0/75） |
| missed_action | 0.0%（0/31） |
| memory_junk | 15.8%（6/38） |
| memory_lost | 0.0%（0/35） |
| unknown_false_positive | 0.0%（0/131） |
| unknown_miss | 0.0%（0/8） |

失败用例：

- `memory-08` "字再大一点" → memory:"candidate"≠["skip"]
- `memory-16` "以后都用PDF" → memory:"profile"≠["candidate"]
- `deliver-03` "给我整一份三亚五天的玩法" → memory:"candidate"≠["skip"]
- `deliver-05` "出一版下周的健身计划" → memory:"candidate"≠["skip"]
- `deliver-19` "不用了" → memory:"candidate"≠["skip"]
- `deterministic-05` "半小时后叫我收衣服" → ask:true≠false；det_intent:"chat"≠["event"]
- `context-05` "帮我看看这份文件\n〔附件：IMG_7.jpg · 图片 · 9 B〕" → material_guide:false≠true
- `context-07` "8点吧" → ask:true≠false；memory:"candidate"≠["skip"]
- `memory-25` "配色换深一点" → memory:"candidate"≠["skip"]
- `memory-32` "以后周报都发我邮箱" → ask:true≠false

延迟/成本（单次结构化判断，deepseek-flash，非思考，162 条）：
- p50 444 ms，p90 517 ms，max 955 ms；失败/超时 0 条（回退规则）
- 平均 tokens：输入 607，输出 87
