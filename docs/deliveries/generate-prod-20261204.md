# 生成生产接线交付
分支 gpt/generate-prod；实际本地基线 c8df54935df67d40f9162500400a5e720bbc86a3，tree e35ec5cbec63e447afb174c2f140b58d10a65f96。用户授权采用本地主仓HEAD；未获取远端1aea9c0，不宣称tree已比对等价。

POST /api/tomorrow/documents 开关关闭仍即时附件；开启通过generateArtifact复用四渲染器，落owner目录，readArtifact校验后返回相同字节附件；X-Artifact-Id/X-Artifact-Hash为hash，X-Artifact-Download-Url为鉴权下载URL。保持ownerWriteSession先行。非法格式仍走原验证，无静默降级。持久化失败返回错误，不伪造产物。生成下载路由原实现不动，开启后由原鉴权/no-store处理。

三轮复审：①核对入口和关态兼容；②隔离临时产物目录，实际四渲染器、落盘、字节一致、owner隔离与未登录拒绝；③全量2378/2378 exit0，架构13/13、跨级24/35，git diff --check通过。专项为1组组合接线测试（身份/解析边界替身，真实渲染和存储），不等于真实HTTP/浏览器验证。测试已挂p5TestFiles。默认开关不改，documents渲染器不改，冻结反例/聊天/前端不改。主仓store SHA256保持5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。

写域：app/api/tomorrow/documents/route.js、package.json、新增server/tomorrow/generate-prod.test.mjs、本报告和原始输出。未部署或启停3803；由DSH合并后开态实测附件与下载路由（含middleware可达性）。没有新增不存在的documents/render路由。产物ID通过headers返回，未改二进制响应为JSON。
