// E0 第 3 批（2026-12-11）：usage.json 导入 tomorrow.sqlite（幂等；--resync 以 JSON 为准覆盖），逐人核对条数。
// 用法：STORE_DATA_DIR=<数据目录> node scripts/ops/migrate-usage-sqlite.mjs [--resync]
// 上线顺序同消息：导入 → TOMORROW_STORE_USAGE=dual 观察 [store-parity] → --resync → 切 sqlite。
import { importUsageToSqlite } from '../../server/tomorrow/usageLedger.js';

const r = importUsageToSqlite({ resync: process.argv.includes('--resync') });
if (!r.ok && r.error) { console.error('读不了 usage.json：', r.error); process.exit(1); }
console.log('账号', r.actors, '新导入', r.inserted, '条；核对', r.mismatched.length ? '不一致 ' + JSON.stringify(r.mismatched).slice(0, 400) : '全部一致');
process.exit(r.ok ? 0 : 2);
