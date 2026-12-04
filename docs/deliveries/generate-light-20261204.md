# Issue 7 生成轻刀交付

分支 gpt/generate-light，基线3858e30。实现generate/service.js、产物GET路由；测试和架构挂载。

三轮复审：一、核对六块/schema/双开关/元数据；二、真实四格式渲染器重复生成验证，OOXML ZIP时间和core创建修改字段归一至固定缓存表示（2000-01-01），实际产物创建时刻仅取meta显式nowMs；三、账号读取隔离、元数据损坏、内容篡改、路径/动作URL/非法值、竞争写入审查。无全局Date替换，无新文档渲染器。

最终全量2373/2373 exit 0；专项12/12，涵盖契约六反例；架构13/13，跨级24/40·35/56。全量原始输出见同目录generate-light-full-20261204.txt。
受保护store哈希保持5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。
冻结反例/聊天/前端/生产进程均未改。工作树测试临时目录独立，生成开关默认关闭不访问输入。

## 契约解释及待收口事项（不得省略）

1. 为避免泄露账号私人产物，路由强制owner会话，Cache-Control采用private no-store（防同浏览器换账号复用缓存），与原契约public immutable不同；目录采用artifacts/<base64url-owner>/<hash>，同hash跨账号独立metadata授权。需DSH确认此保护优先的修订。
2. JSON卡片对规范化JSON字节做SHA384；文档对归一化后的实际二进制做SHA384，因此下载字节可重算验证。四哈希SHA256不参与寻址。文档binary无法作为canonicalJSON，采用此明确解释。
3. kind模板表决定返回块配方，不合成/改写文案；调用方提供blocks。unknown默认拒绝，显式default仅text。
4. 下载路由源码已实现身份校验、白名单预览/Office下载、nosniff和filename编码，但未启动Next实例验证真实HTTP/浏览器链；测试验证service及下载信封，DSH需在收口时验证路由与middleware可达性。
5. 原契约要求hash即URL同内容幂等，仍存在显示文本空白是否算同内容的业务歧义；本实现忽略JSON键顺序和序列化空白，保留字符串内部空白原意。
6. 配方声明不等于前端渲染；未接生产feed/chat。未经DSH确认上述契约差异不得标生产完成。

最终补验：新增两项路由处理器隔离测试（身份边界替身），验证拒绝未登录/无权owner、附件头、no-store和Vary；不替代真实Next与middleware测试。新增夹具首次路径多一级导致ENOENT，修正后12/12及全量2373/2373通过。
