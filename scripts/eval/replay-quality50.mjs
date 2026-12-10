// F1 质检前移 · 50 句回放（离线默认 / --live 真模型）
// 用法：
//   node scripts/eval/replay-quality50.mjs                 # 离线：确定性重写替身，零模型、零网络
//   node scripts/eval/replay-quality50.mjs --explain       # 逐条列出命中/动作
//   node --env-file=<主仓 .env.local> scripts/eval/replay-quality50.mjs --live
//                                                          # 真模型重写（只对 50 句里的命中轮发起，约 16 次调用）
// 口径：数据用 scripts/eval/cases.json 前 50 条聊天用例（固定、冻结）；基线=reply.js 现状（命中补更正）。
// 说明：这是离线验证工具（不是运行时路径），放在 eval 区是为了不新增运行时模型直连.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { replayChatCases, rewriteWithTurn, safeRewrite } from '../../server/tomorrow/quality/precheck.js';
import { generateReply } from '../../server/tomorrow/chat/reply.js';
import { modelStatus } from '../../server/ports/model.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const LIVE = process.argv.includes('--live');
const EXPLAIN = process.argv.includes('--explain');
const LIMIT = 50;

const cases = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/eval/cases.json'), 'utf8')).cases;
const model = modelStatus();

// 真模型重写走生产同一条路（turn.generate → reply.js::generateReply）：只喂 system + 用户原话 + 草稿 + 更正提示。
const replayTurn = {
  turnId: 'quality-replay',
  actor: 'quality-replay',
  generate: (reply, options = {}) => generateReply({
    actor: 'quality-replay',
    reply,
    signal: options.signal,
    dispatch: options.dispatch,
    emit: options.emit || (() => {}),
    onUsage: () => {}, // 回放不记用量账（不写业务数据）
  }),
};

const rewrite = LIVE
  ? (request) => rewriteWithTurn({ ...request, turn: replayTurn, reply: { ...request.reply, model, maxTokens: 1024 } })
  : safeRewrite;

const result = await replayChatCases({ cases, limit: LIMIT, rewrite });
const summary = { mode: LIVE ? 'live-model' : 'offline-stub', model: LIVE ? model.model : null, requestMode: LIVE ? model.requestMode : null, ...result.summary };
console.log(JSON.stringify(summary, null, 2));

if (EXPLAIN) {
  for (const row of result.rows) {
    if (!row.hit) continue;
    console.log([row.id, row.scene, row.action, row.reason || '', (row.fired || []).join('+')].join('\t'));
  }
}

// 门禁：F1 的编造类更正必须不高于基线；正常轮不得被改（summary.cleanChanged 必须 0）
process.exitCode = (summary.corrections <= summary.baselineCorrections && summary.cleanChanged === 0) ? 0 : 1;
