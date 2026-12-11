// E0 第 2 批（2026-12-11）：memory.json 导入 tomorrow.sqlite（以 JSON 为准整份对齐，可重跑），逐集合核对条数。
// 用法：STORE_DATA_DIR=<数据目录> node scripts/ops/migrate-memory-sqlite.mjs [--resync]
// 上线顺序同消息 / 用量 / 后台任务：① 导入 → ② TOMORROW_STORE_MEMORY=dual 观察 [store-parity] 为 0
//   → ③ --resync 再导一次（以 JSON 为准覆盖库，双写期若有差异在这里回退）→ ④ 切 sqlite。
// 回退：切回 json 即可（dual 期间 JSON 一直是完整真相）。
import { importMemoryToSqlite } from '../../server/tomorrow/memory/backend.js';

const r = importMemoryToSqlite({ resync: process.argv.includes('--resync') });
if (!r.ok && r.code) { console.error('导入失败：', r.code, r.message || ''); process.exit(1); }
const show = (c) => Object.entries(c).map(([k, v]) => k + '=' + v).join(' ');
console.log('JSON 条数：', show(r.json));
console.log('SQLite 条数：', show(r.sqlite), r.skipped ? '（库里已有数据，跳过；要覆盖请加 --resync）' : '');
console.log(r.ok ? '逐集合一致（差异 0）' : '不一致：' + r.diff);
process.exit(r.ok ? 0 : 2);
