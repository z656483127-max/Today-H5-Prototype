const { execFileSync } = require('node:child_process');

const flags = [
  'TOMORROW_CHAT_RULE_CLARIFICATIONS',
  'TOMORROW_CHAT_LONG_TASK_CONTEXT',
  'TOMORROW_CHAT_NATIVE_STREAM',
];
const validVersion = value => /^[0-9a-f]{7,40}$/u.test(value ?? '');

function releaseState(env = process.env) {
  return {
    version: validVersion(env.TOMORROW_BUILD_SHA) ? env.TOMORROW_BUILD_SHA.slice(0, 7) : 'unknown',
    flags: Object.fromEntries(flags.map(flag => [flag, env[flag] === '1'])),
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
