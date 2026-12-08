// 生成 4 种真实文档到临时目录（供 office 工具验证可打开）
import { renderDocument } from '../server/tomorrow/documents/service.js';
import fs from 'node:fs';
import path from 'node:path';

const out = 'C:/Windows/TEMP/dsh-doc-out';
fs.mkdirSync(out, { recursive: true });

const markdown = `# 2026 年第四季度复盘

## 关键进展
- 判断系统六单元上线：四声音、六缺件、关系代价、因果链、空白预判
- 聊天三路径闭环：规则追问零调用、真实流式、任务确认
- 记忆引擎：三档检索 + 版本链 + 四哈希留痕

## 数据一览
| 指标 | 数值 | 说明 |
| --- | --- | --- |
| 全量测试 | 2238 | 全部通过 |
| 冻结反例 | 42 组 | 全绿 |
| 跨级依赖 | 24/35 | 门禁内 |

## 下一步
1. 内测放行（10 人）
2. 部署远程 HTTPS
3. 多步任务执行器`;

const results = [];
for (const format of ['pptx', 'xlsx', 'pdf', 'docx']) {
  const r = await renderDocument({ format, title: '2026 Q4 复盘', markdown });
  if (!r.ok) { results.push({ format, ok: false, error: r.code || r.message }); continue; }
  const file = path.join(out, r.filename);
  fs.writeFileSync(file, r.buffer);
  results.push({ format, ok: true, file, size: r.buffer.length, mime: r.mime });
}

console.log(JSON.stringify(results, null, 2));
process.exit(results.every(r => r.ok) ? 0 : 1);
