// 测试隔离（cc 2026-12-06）：作为测试文件的第一条 import，在主存储模块加载前把 STORE_DATA_DIR 指到临时目录。
// server/store/sqlite.js / json.js 在模块加载时就定下数据目录，未注入 deps 的默认读路径（今日 feed、禁忌、任务源）
// 会打开 data/app.sqlite——p5-isolation-check 实测 tck-backend / contract / qa-context-injection 三个测试动了主库 mtime。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (!process.env.STORE_DATA_DIR) process.env.STORE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-test-store-'));
