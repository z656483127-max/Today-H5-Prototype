const { execFileSync } = require('node:child_process');

const flags = [
  'TOMORROW_CHAT_RULE_CLARIFICATIONS',
  'TOMORROW_CHAT_LONG_TASK_CONTEXT',
  'TOMORROW_CHAT_NATIVE_STREAM',
  'FEED_BATCHES',
  'CARD_SCHEMA_V2',
  'MANAGE_BYPASS',
  'JUDGE_IMPORTANCE_V2',
];
const validVersion = value => /^[0-9a-f]{7,40}$/u.test(value ?? '');

// 密钥一律只报「是否已配置」，绝不返回密钥值。
function secretConfigured(value, minLength) {
  return typeof value === 'string' && value.length >= minLength;
}

function releaseState(env = process.env) {
  return {
    version: validVersion(env.TOMORROW_BUILD_SHA) ? env.TOMORROW_BUILD_SHA.slice(0, 7) : 'unknown',
    flags: Object.fromEntries(flags.map(flag => [flag, env[flag] === '1'])),
    // 存储后端状态（与 /api/health 同一口径：STORE_BACKEND==='json' 否则 sqlite）。
    storage: {
      backend: env.STORE_BACKEND === 'json' ? 'json' : 'sqlite',
      feedBatchesCursorSecret: secretConfigured(env.FEED_BATCHES_CURSOR_SECRET, 32),
    },
    // 调度状态：进程内调度器是否启用；管理队列恢复轮询仅 MANAGE_BYPASS=1 且 GUARDIAN_TOKEN 已配时启动。
    scheduling: {
      schedulerEnabled: env.SCHEDULER_ENABLED !== '0',
      manageRecoveryPolling: env.MANAGE_BYPASS === '1' && secretConfigured(env.GUARDIAN_TOKEN, 1),
    },
  };
}

function logRelease(root, env = process.env) {
  if (!validVersion(env.TOMORROW_BUILD_SHA)) {
    try {
      env.TOMORROW_BUILD_SHA = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
      }).trim();
    } catch {
      // Build artifacts deployed without Git can supply the SHA explicitly.
      env.TOMORROW_BUILD_SHA = 'unknown';
    }
  }
  // Next reloads dotenv during prepare; preserve the launch-time Git SHA in its initial snapshot.
  if (env === process.env) require('@next/env').updateInitialEnv({ TOMORROW_BUILD_SHA: env.TOMORROW_BUILD_SHA });
  console.log('[tomorrow-release]', JSON.stringify(releaseState(env)));
}

module.exports = { releaseState, logRelease };
