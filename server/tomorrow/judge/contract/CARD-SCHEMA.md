# 卡片五层契约（CARD-SCHEMA v2，待 DSH 复审）

> 阶段⑦呈现的声明协议，关联④生成和⑥管理；本批只定契约，不修改现有生产协议/渲染器。
> 依据：C:/todaycap/tck-flexibility-crosscheck.md（43项、72%为旧方案覆盖统计）；C:/todaycap/tck-recheck-independent.md（54项、85–90%为满足前提后的可对齐估计）。两者分母与目标不同，不是本产品完成率。本次接受两份独立报告结论，不再回挖样本。
> 铁律：服务端生成声明数据，宿主校验和授权后渲染/调度；无动态代码、原始HTML/CSS/SVG入口。kind不是布局模板上限，不据样式推断用户状态。

## 一、五个真实方言及统一迁移（源码核对基线 e1662f6）

| 方言/权威位置 | 现状（不是设计推断） | v2显式适配 |
|---|---|---|
| lib/cards.js CardSchema | 五kind：weather/news/brief/market/custom；五块text/list/kv/timeline/quote；body；timeline.items.time；chat.fill/card.dismiss/open.url，字符串payload，primary/default/ghost | body→sections body children；custom→unknown待确认，不猜成insight；chat.fill→chat.composer.fill，字符串→{text}；open.url→web.open须校验URL；card.dismiss→宿主反馈，不映射到connector.navigate；default/ghost→secondary，记录迁移依据 |
| lib/cardgen.js + components/ui.jsx | 八kind、13块；timeline.time；progressCompare.items{label,ratio,value}；grid.items{n,k}；ActionCard旧消费与payload存在差距 | 指标grid→container(grid) children statTile{label:k,value:n}；progressCompare→progressGroup，ratio显式保留为ratio，不反推current/total；原动作需适配，不把label当payload.text；checklist/callout/chart/image/link等按v2叶子/复合类型显式迁移，未知类型拒绝 |
| server/tomorrow/generate/service.js | 六块text/list/kv/timeline/progress/grid；timeline.at；grid{columns[],rows[][]}；progress{label,current,total,unit?}；两动作白名单；schemaVersion:1 | 数据grid→table，不与布局容器混名；progress保留真实量；八kind沿用CLASSIFY-MAP；新增v2校验链须独立版本启用，不能让v1静默接收v2 |
| server/pipeline/generate.js | manifest schemaVersion:1/manifestVersion:3、abi:v1、locale、slots.actions.defaultValue；local_假hash | manifest字段映射保留；slots声明与运行时取值分开；假hash不能进入产物存储，采用时由真实SHA-384替换；不宣称已是v2生成产物 |
| server/tomorrow/presentation/feed.js | presentCardContract version:1，elements含title/conclusion/basis/uncertainty/sources/timing/actions；动作字段type/enabled | 七要素保持语义与来源；转入header/sections/evidence，不丢uncertainty.recorded；actions.type→action须明确payload，enabled不能代替授权；taskId保留目标关联，不能当产物hash |

迁移必须显式声明 dialect/version。拒绝同一输入混用旧新字段：如timeline同时at/time、grid同时items/columns，除非两者适配后严格相同并保留迁移记录；默认拒绝冲突。不靠字段猜来源，未知方言待确认。

时间适配：旧time（如“下午三点”）只进入displayTime，at=null且unknown标注；只有有时区的ISO时间或已知明确时间戳可归一UTC，禁止补当前日期。

## 二、统一信封、版本及权威

```json
{
 "object":"card","schemaVersion":2,"manifestVersion":3,"id":"card-id","version":1,
 "kind":"task","name":"示例名称","summary":"有依据的摘要",
 "type":"feed","engines":{"abi":"json-card/v2"},
 "sizes":["fill-auto"],"defaultSize":"fill-auto","defaultState":{},
 "locale":{"default":"zh-Hans","supported":["zh-Hans"]},
 "surface":{"variant":"default"},"sections":[],"actions":[],
 "slots":{"actions":{"defaultValue":[]},"updatedAt":{"defaultValue":null}},
 "evidence":{"basis":[],"uncertainty":{"recorded":false,"items":[]},"sources":[]},
 "unknown":[]
}
```

JSON-card ABI不是TCK React ABI，不能将engines.abi写成v1并冒充可直接加载.tckb。schemaVersion/manifestVersion/业务version/产物hash四者独立。id稳定，内容版本不可变，新内容新hash；历史反馈绑定目标version/hash，不改写旧裁决。
kind唯一来自分类八类；unknown默认待确认，GENERATE_USE_DEFAULT=1的v1文本降级不自动授予v2能力。批次id/kind/pushedAt/order/isRead/showInFeed归批次信封，不能用卡片createdAt代替。声明与真实模型/fixture状态分开。

## 三、第一层：叶子与复合块

共同字段：{id,type,style?,actionRefs?}；ID卡内唯一，未知类型整体拒载并返回unknownBlocks，不静默丢块。

- 叶子：checklist{items:[{text,done:boolean}]}、callout{tone,text}、text{text或inlines}、list{items}、kv{items:[{k,v}]}、quote{text,cite?}、timeline{items:[{at,displayTime?,text}]}、table{columns,rows}、progress{label,current,total,unit?,baseline?,target?}、image{src,alt}、link{label,url}、divider{line:solid|dashed}、spacer{size}、badge/chip{text,tone}、icon{name,label}。
- inlines仅text/emphasis/strong/strike/code/link的结构化文本段，转义输出；不支持HTML片段、onclick或模板插值。链接只允许宿主认可的https/http，拒javascript/data/file与协议相对URL；图片仅已批准的HTTPS来源或受鉴权产物，禁止任意tracking默认加载。
- 复合：statTile{label,value,delta?,tone?,miniBar?}、newsRow{badge?,title,description?,source,date?,actionRefs?}、stageBadge{number,label,state}、dotStreak{days:[{date,state}]}、eventRow{at,displayTime?,title,place?,tone?,actionRefs?}、progressGroup{items:[{label,ratio,value}]}、expandable{summary,children,initialExpanded:false}。
- chart{kind:line|bar|donut|gauge|stacked|gantt|sparkline|route|dots,series,axes?,annotations?,thresholds?,ariaLabel}：只提供白名单图表参数；生成端给有限数值与坐标，空样本显示unknown，不生成装饰性假数据。面积渐变/阈值线/峰值标签均为结构化声明，不开放path。
- progress current≥0、total>0或null；未知总量不能算比例。progressGroup ratio仅接受0..1且保留显式预计算来源；显示value与ratio不一致须拒绝或标冲突，不默默覆盖。
- 初始资源预算（本项目设计提案，不冒称样本原阈值）：text≤2000字符；list≤12；kv≤16；timeline≤24；table≤8列/40行且行宽一致；图表总数据点≤1000；actions≤20；payload.text≤16000字符。超限拒绝，不截断；后续调预算须版本化并增加独立反例。

## 四、第二层：容器、嵌套与尺寸

唯一布局结构：{type:'container',layout:'row'|'col'|'grid',children:Node[],gap,align?,tracks?}。不再让type=grid同时表示数据矩阵与布局。
tracks为结构化数组：{unit:'auto'}或{unit:'fr',value:1..12}，最多8轨；不接受任意CSS template。grid span 1..轨数，禁止越界。容器只排已有数据，不作条件表达式计算。
sections为有序{role:'header'|'title'|'subtitle'|'body'|'footer',children}，均可省略，不强制固定骨架；至少一处非空可访问内容。嵌套允许组合但不能无限：深度≤8、总节点≤256、全JSON≤256KiB，循环/重复ID/孤立actionRef拒绝。expanded是宿主本地状态，不能执行任意状态脚本。
sizes允许fill-auto/1x1/2x1，defaultSize必须包含在sizes；宿主拥有外层chrome，卡内面板不改变宿主边框职责。subgrid以共享tracks的确定性参数表达，不接收选择器字符串。

## 五、第三层：样式与受限任意值

卡级和节点style同一白名单：accent、theme、density、tone、radius、spacing、typography、hover、transition。
accent/tone色板：sky/teal/cyan/amber/rose/emerald/indigo/red/green/slate/orange；动作color初始仅sky/red（报告确认的样本值，其余不是已证实宿主枚举）。
theme由宿主light/dark控制，节点可声明两套token值，不使用简单反色滤镜；auto指宿主选择，不能将浏览器prefers-color-scheme当跨边界唯一真相源。density fine/coarse调字号/间距/触控命中区，coarse命中目标至少44px。
surface.variant=default|gradient|bleed；gradient仅两个受控颜色+angle(0..360)，不接收CSS字符串。
允许任意值逃生舱仅字段化：fontSizePx有限数值10..72、radiusPx0..32、gapPx0..48、opacity0..1、lineHeight1..2、letterSpacingEm -0.05..0.2、hexColor严格#RRGGBB或#RRGGBBAA。禁止className/style字符串、url()/var()/calc()/选择器、任意CSS属性。未知属性整体拒绝，不靠正则拼成自由CSS。
hover只允许tone切换、arrowOffsetPx(-2..2)、dividerOpacity0..1；仅支持hover的设备启用；transition durationMs0..300，尊重reduced-motion。图标来自宿主白名单注册表，拒绝动态模块导入、远程SVG和raw path。

## 六、第四层：三个动作名与挂载点

统一描述符 {id,label,action,payload,variant:'primary'|'secondary',color:'sky'|'red'}。

| action | payload | 边界 |
|---|---|---|
| chat.composer.fill | {text} | 仅填输入框，不自动发送，不授权工具执行 |
| web.open | {url,title?} | URL白名单、宿主外链策略；新窗口noopener/noreferrer |
| connector.navigate | {connectorId} | 仅导航到注册连接器配置页，不等于已授权连接或触发采集 |

挂载点为卡级footer、块/整行inline、icon button（必须ariaLabel）；由actionRefs引用动作ID，禁止嵌套点击区或同一按钮触发两次。主次色不能表达业务授权，禁提/屏蔽/延期未解除时不得以启用按钮绕过。
旧card.dismiss不列入桥三动作，映射到宿主对象级反馈/撤下；不等于永久禁提，更不能用connector.navigate代替。

## 七、第五层：槽位解析与反馈闭环

声明层slots.actions.defaultValue为动作数组；slots.updatedAt.defaultValue为null或{timestamp,label}。运行时宿主注入单独hostSlots，不能覆盖整张卡或任意字段。
优先级：已校验的宿主注入（包含显式[]/null清空）> 已校验的声明默认；不存在才读默认，不用||吞空数组或null。注入后的所有动作同样过白名单/授权校验，未知slot拒绝。timestamp须可解析带时区ISO，非法置null+unknown，不补现在。
宿主chrome和卡内footer可两通道显示槽位，但同actionId每次点击只调度一次；宿主决定唯一挂载，不能双重执行。updatedAt表示来源更新时间，不伪造成采集/生成成功。

反馈独立于三个桥动作：useful / not-interested / adjust / report；API如已有not_interested或reports方言必须显式映射。adjust{text≤2000,requestId,suggestions:['keep_following','show_first']}；report{type:'inaccurate'|'duplicate',requestId}；未知建议/举报类型拒绝。
反馈绑定owner会话+cardId+version+hash。adjust持久受理后202，异步operationId可查询queued/applied/version_conflict/failed；只有新版本及真实产物写成功才返回新hash，未完成不能替换旧卡为成功。重放幂等，异载荷冲突，版本冲突不覆盖。report只宣称受理和负样本记录，不宣称算法阈值自动改变；仍缺的阈值消费接线按MANAGE-MAP另行验收。not-interested仅此对象，扩大主题须确认；撤回可恢复投影但不改历史。

## 八、明确接受的三项损失与宿主待建项

1. 图灵计算→生成端预计算；宿主仅白名单格式化（number/currency/percent/duration/date），不支持eval、循环、网络或任意公式。币种/locale显式给定，不把比值误当百分数。
2. 自定义SVG不支持：不提供raw SVG/path逃生舱。图表/图标只能宿主确定性白名单组件，手绘删除线等不宣称像素一致。
3. 任意Tailwind→受限属性/token/有限数值，牺牲任意选择器、任意工具类及无限样式组合。

JSON字段声明不等于宿主已实现。主题面、图标注册表、动作桥、slots注入、失败卡、可访问性、内容隔离均须另建验收；不执行TSX编译链。CRDT/usePersistState样本无使用证据，本刀不实施持久补丁；defaultState只声明，expand本地可重置。无表单生产证据，本刀不加入任意表单执行能力。

## 九、六组反例（实现前冻结候选）

1. 方言冲突：混合columns/rows与items{n,k}拒绝；progressCompare无原量不捏造total；time无日期不补今天。
2. 递归与非法块：深度9、257节点、循环、未知块、重复ID、越轨span整卡拒载，不静默截断/扁平化。
3. 样式注入：className、url()、rawSVG、javascript链接、越界任意值拒绝；light/dark/coarse与reduced-motion分别验证。
4. 动作/slot：未知动作拒绝；空[]/null注入确实清空默认；同ID双挂载不重复调度；填框不发送，导航不授予连接权。
5. 反馈/权限：跨owner/旧版本adjust拒绝或冲突；202不等于重生成完成；重复requestId同载荷幂等，异载荷冲突；report不冒称阈值已改。
6. 开关/版本/寻址：默认关闭零读写零渲染变化；v2不会误投v1渲染器；不支持时显示受控失败卡，不渲染半张成功卡；未知kind不默认；canonical JSON产物SHA384与记录四哈希分离，slots运行时变化不冒充旧hash内容已重写。

## 十、旁路与分步采用

CARD_SCHEMA_V2=1显式启用，默认关；不隐式开启GENERATE_BYPASS/MANAGE_BYPASS/STORE_PROFILE。关态不进行迁移/注入/写入，旧链行为保持；开关不是业务授权。
原v1产物继续原协议，不原地改字节/hash。v2规范化必须在hash之前完成；默认slots属于内容寻址输入，运行时hostSlots是独立可追溯信封，不改不可变原产物。
实施顺序：方言适配与校验→容器/复合块→样式→动作/slots→反馈闭环；每步验收专项/独立场景/架构与真实宿主入口，不能用契约存在或报告预测百分比宣布产品已完成。损失项、降级项及未接线项逐项保留。


---

## 十一、未知属性处理（DSH 裁定 2026-12-04，rev3）

未知输入按【层级】区分拒绝策略（不是一刀切）：

1. **样式属性未知 → fail-soft**：
   - 只丢掉那个未知样式属性，卡片照常渲染
   - 理由：样式是装饰性的——多一个 accent 色就整卡白屏，用户体验代价太大；
     安全边界应守结构与块，不守装饰属性
2. **结构/块/动作未知 → fail-closed**：
   - 整体拒绝（整卡不渲染 + unknown 记录），安全边界不动
   - 覆盖：未知块类型、未知容器、未知动作名、未知挂载点、未知槽位
3. **校验顺序**：先结构/块/动作（fail-closed）→ 后样式（fail-soft）
   ——结构错了就不渲染；样式错只丢属性

> 实施：渲染器迭代时按本分工调整 applyStyle（当前实现是 style 未知即整卡返回，
> 属 fail-closed 过度——下次迭代改 fail-soft）。
