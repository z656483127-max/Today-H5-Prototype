// 夜间记忆重建执行端点（真实执行，写盘）
//   POST /api/tomorrow/nightly/run → 遍历所有 actor 各执行一次夜间重建（需 x-guardian-token，fail-closed）
// 与 /api/tomorrow/nightly/rebuild（只读计划）的区分：
//   · rebuild 只 list → plan → 返回 counts/summary，不改任何记忆（现状保留）；
//   · run 调 scheduleNightlyReflection 真执行（刷新/压缩/过期 + 运行回执 + 版本历史写 memory.json），
//     返回产物摘要（built factId、run id、rollbackToken、窗口、幂等 duplicate）。
// 调度在 custom server（server.js）每天凌晨 3 点（night 反思窗口内）fetch 本端点。
// 红线：未配 GUARDIAN_TOKEN / token 不匹配 → 403（与 rebuild 同一 fail-closed 口径，middleware 亦拦截）；
//       now 不在三时间窗（morning[6,12) / evening[18,22) / night>=22 或 <6）→ 每 actor 显式
//       nightly.out_of_window，不写盘（沿用 runner 冻结口径）。
import { listActors } from '@/server/tomorrow/pushGuardian';
import { scheduleNightlyReflection } from '@/server/tomorrow/nightlyRunner';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { beatLoop } from '@/server/tomorrow/loopHeartbeat';
// 调度内核（AGENT-ROLES §6.3）：每人的夜间整理是 memory.nightly 作业，与他的每轮记忆维护/画像重写同一条记忆车道串行（不并发写记忆库）
import { runJob } from '@/server/tomorrow/kernel/scheduler';
// 夜间顺带补写日记（Today「下次反思：今晚约 3 点」）：后台排，不等、不影响整理结果
import { ensureDiaries } from '@/server/tomorrow/application/diaries';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NOTE = '真实执行：产物已写记忆存储（memory.json）；/api/tomorrow/nightly/rebuild 仍为只读计划';

async function handlePost(request) {
  // 内部调度认证（fail-closed）：配了 token 必须匹配；未配 token 直接拒绝（无法证明调度方身份）。
  const token = request.headers.get('x-guardian-token') || '';
  const expected = process.env.GUARDIAN_TOKEN || '';
  if (!expected) {
    return Response.json({ ...errorBody('demo.forbidden', '需配 GUARDIAN_TOKEN'), note: '需配 GUARDIAN_TOKEN' }, { status: 403 });
  }
  if (token !== expected) {
    return Response.json(errorBody('demo.forbidden', 'guardian token mismatch'), { status: 403 });
  }

  // 可选 now（epoch ms）覆盖：生产调度不传 → 服务器当前时间；人工复核/测试可指定窗口内时刻（确定性）。
  let now = Date.now();
  // ② 裸读收口（DSH 任务② 第二轮）：统一 parseJsonObject，流式计数 413/非法 JSON 400/非对象 400；
  // optional：空请求体放行，照旧走服务器当前时间默认（生产调度不带体）。
  const parsed = await parseJsonObject(request, { optional: true });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  if (body.now !== undefined) {
    if (!Number.isFinite(Number(body.now))) {
      return Response.json(errorBody('demo.invalid_input', 'now 必须是有限数字（epoch ms）'), { status: 400 });
    }
    now = Number(body.now);
  }

  const actors = listActors(process.env, { scope: 'nightly' });
  const results = [];
  for (const actor of actors) {
    try { ensureDiaries(actor, { trigger: 'nightly' }); } catch { /* 日记补写失败不影响夜间整理 */ }
    try {
      const result = await runJob('memory.nightly', { actor, key: 'nightly:' + now, trigger: 'nightly', timeoutMs: 10 * 60e3 },
        () => scheduleNightlyReflection({ actor, now }));
      if (result.code === 'job_error') { results.push({ actor, ok: false, error: result.message }); continue; }
      if (!result.ok) {
        results.push({ actor, ok: false, code: result.code, message: result.message });
        continue;
      }
      results.push({
        actor,
        ok: true,
        window: result.window,
        duplicate: result.duplicate === true,
        summary: {
          built: result.run.built.map(item => item.factId),
          builtCount: result.run.built.length,
          startedAt: result.run.startedAt,
          finishedAt: result.run.finishedAt,
        },
        run: { id: result.run.id, window: result.run.window, rollbackToken: result.run.rollbackToken },
      });
    } catch (e) {
      results.push({ actor, ok: false, error: String((e && e.message) || e) });
    }
  }
  return Response.json({
    object: 'nightly-run',
    actors: actors.length,
    now,
    executedAt: new Date(now).toISOString(),
    note: NOTE,
    results,
  });
}

// L1 回路心跳（cc 2026-12-06）：每次被定时器调用都打点；401/403（token 不对）也算失败，暴露配置问题。
export async function POST(request) {
  let response;
  try { response = await handlePost(request); }
  catch (error) { beatLoop('nightly_rebuild', { ok: false, note: String(error && error.message || error) }); throw error; }
  beatLoop('nightly_rebuild', { ok: !!response && response.status < 400, note: response ? 'HTTP ' + response.status : '' });
  return response;
}

