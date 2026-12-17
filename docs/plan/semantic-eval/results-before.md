## Before（当前规则）

| 类别 | 准确率 | 原句 | 未见改写 |
|---|---|---|---|
| wish | 66.7%（14/21） | 83.3%（5/6） | 60.0%（9/15） |
| delegate | 56.3%（9/16） | 100.0%（4/4） | 41.7%（5/12） |
| done | 93.8%（15/16） | 100.0%（4/4） | 91.7%（11/12） |
| unknown | 56.7%（17/30） | 62.5%（5/8） | 54.5%（12/22） |
| memory | 87.5%（28/32） | 100.0%（10/10） | 81.8%（18/22） |
| deliver | 76.0%（19/25） | 100.0%（3/3） | 72.7%（16/22） |
| deterministic | 80.0%（12/15） | 100.0%（4/4） | 72.7%（8/11） |
| context | 85.7%（6/7） | — | 85.7%（6/7） |

| 指标 | 值 |
|---|---|
| overall | 74.1%（120/162） |
| overall_unseen | 69.1%（85/123） |
| overall_holdout2 | 75.7%（28/37） |
| unnecessary_ask | 1.3%（1/76） |
| over_artifact | 1.0%（1/105） |
| missed_artifact | 33.3%（6/18） |
| false_action | 4.0%（3/75） |
| missed_action | 29.0%（9/31） |
| memory_junk | 2.6%（1/38） |
| memory_lost | 22.9%（8/35） |
| unknown_false_positive | 10.7%（14/131） |
| unknown_miss | 0.0%（0/8） |

失败用例：

- `wish-05` "最近在考虑买房" → memory:"skip"≠["candidate","profile"]
- `wish-07` "琢磨着明年换个城市生活" → memory:"skip"≠["candidate","profile"]
- `wish-09` "年底想把房贷还清" → memory:"skip"≠["candidate","profile"]
- `wish-10` "下个月准备开始健身" → action:true≠false
- `wish-11` "这两年想攒钱买套小房子" → memory:"skip"≠["candidate","profile"]
- `wish-15` "打算今年把驾照考了" → memory:"skip"≠["candidate","profile"]
- `delegate-05` "你帮我把下周的家长会张罗一下" → action:false≠true
- `delegate-06` "麻烦把搬家这事儿给我统筹起来" → action:false≠true
- `delegate-08` "替我把年会节目定下来" → action:false≠true
- `delegate-11` "帮我操办一下爸妈结婚纪念日" → action:false≠true
- `delegate-12` "帮我把这周的周会议程拟一下" → artifact:false≠true
- `done-07` "纪要我整理好发群里了" → action:true≠false；artifact:true≠false；completion:undefined≠true
- `unknown-06` "火锅" → unknown:true≠false
- `unknown-07` "苹果" → unknown:true≠false
- `unknown-08` "区块链" → unknown:true≠false
- `unknown-13` "元宇宙" → unknown:true≠false
- `unknown-14` "番茄钟" → unknown:true≠false
- `unknown-15` "内卷" → unknown:true≠false
- `unknown-16` "躺平" → unknown:true≠false
- `unknown-19` "奶茶" → unknown:true≠false
- `unknown-21` "腰疼" → unknown:true≠false
- `unknown-23` "车将" → unknown:true≠false
- `memory-12` "再短一些" → unknown:true≠false
- `memory-22` "我每天早上六点起" → action:true≠false
- `memory-24` "跟我说话别那么正式" → memory:"skip"≠["candidate","profile"]
- `deliver-03` "给我整一份三亚五天的玩法" → action:false≠true；artifact:false≠true
- `deliver-05` "出一版下周的健身计划" → artifact:false≠true
- `deliver-06` "做张表把这个月开销列一下" → action:false≠true；artifact:false≠true
- `deliver-08` "弄个PPT讲讲我们Q3的数据" → memory:"candidate"≠["skip"]
- `deliver-09` "帮我写一份给物业的投诉信" → artifact:false≠true
- `deterministic-05` "半小时后叫我收衣服" → det_intent:"chat"≠["event"]
- `deterministic-06` "每周五下午五点提醒我写周报" → ask:true≠false；det_intent:"chat"≠["routine"]
- `context-05` "帮我看看这份文件\n〔附件：IMG_7.jpg · 图片 · 9 B〕" → material_guide:false≠true
- `wish-18` "回头想把老家的房子翻新一下" → memory:"skip"≠["candidate","profile"]
- `delegate-14` "麻烦你跟进一下报销进度" → action:false≠true
- `delegate-15` "帮我把新员工入职流程走一遍" → action:false≠true
- `unknown-26` "电动车" → unknown:true≠false
- `unknown-27` "早高峰" → unknown:true≠false
- `unknown-28` "多巴胺" → unknown:true≠false
- `memory-32` "以后周报都发我邮箱" → memory:"skip"≠["candidate","profile"]
- `deliver-21` "帮我拟一份租房合同" → action:false≠true；artifact:false≠true
- `deterministic-14` "我每天早上六点起床" → det_intent:"routine"≠["chat"]
