// E0 存储迁移（2026-12-11）：把 messages.json 导入 tomorrow.sqlite（幂等，可重跑；已有的序号跳过），并逐会话核对条数。
// 用法（运维）：STORE_DATA_DIR=<数据目录> node scripts/ops/migrate-messages-sqlite.mjs
// 推荐上线顺序：① 导入 → ② TOMORROW_STORE_MESSAGES=dual 跑一段时间，看 [store-parity] 日志为 0 → ③ 再导入一次补齐 → ④ 切 sqlite。
// 回退：切回 json 即可（dual 期间 JSON 一直是完整真相；切 sqlite 之后的新消息需先反向导出，见交接文档）。
import { importMessagesToSqlite } from '../../server/tomorrow/messageStore.js';

const r = importMessagesToSqlite({ resync: process.argv.includes('--resync') }); // --resync：以 JSON 为准覆盖（双写期有不一致时用）
if (!r.ok && r.code) { console.error('读不了 messages.json：', r.code, r.message || ''); process.exit(1); }
console.log('会话', r.conversations, '新导入', r.inserted, '条；核对', r.mismatched.length ? '不一致 ' + JSON.stringify(r.mismatched).slice(0, 400) : '全部一致');
process.exit(r.ok ? 0 : 2);
