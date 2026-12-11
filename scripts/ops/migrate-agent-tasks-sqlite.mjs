// E0 第 4 批（2026-12-11）：agent-tasks.json 导入 tomorrow.sqlite（以 JSON 为准整份对齐，可重跑），核对条数。
// 用法：STORE_DATA_DIR=<数据目录> node scripts/ops/migrate-agent-tasks-sqlite.mjs
// 上线顺序同消息 / 用量：导入 → TOMORROW_STORE_AGENT_TASKS=dual 观察 [store-parity] → 再导一次 → 切 sqlite。
import { importAgentTasksToSqlite } from '../../server/tomorrow/agentTasks/store.js';

const r = importAgentTasksToSqlite();
if (!r.ok && r.code) { console.error('读不了 agent-tasks.json：', r.code, r.message || ''); process.exit(1); }
console.log('后台任务 JSON', r.tasks, '条，SQLite', r.sqlite, '条：', r.ok ? '一致' : '不一致');
process.exit(r.ok ? 0 : 2);
