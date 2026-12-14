## 改了什么
- 范围（frontend / backend）：
- 涉及页面/文件：
- 一句话说明：

## 验收（必填，贴输出）
- [ ] `node scripts/run-p5.cjs` 全绿（tests / pass / fail / skip）
- [ ] `npx tsc --noEmit` 0 错
- [ ] `npm run build` 通过
- [ ] 浏览器冒烟：390×844，页面/入口清单（0 pageerror / 0 非 session 4xx）
- [ ] 截图路径 / 前面对照（视觉类改动必填）

## 边界确认
- [ ] 没改对方目录（前端不改 server/app/api；后端不改 public/workspace）
- [ ] 没提交密钥/.env.local/生产数据
- [ ] 没删/弱化测试断言；测试条数变化已说明（并附 `update-p5-manifest` 结果）
- [ ] 没动经典版首次引导；没把"记忆确认卡"加回来

## 需要协作
- 需要后端接口/字段：<无 / 具体>
- 需要前端适配：<无 / 具体>
