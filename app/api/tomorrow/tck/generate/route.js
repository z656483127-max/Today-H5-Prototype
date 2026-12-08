// POST /api/tomorrow/tck/generate —— 生成今日卡（任务卡⑨ 接口 + ⑩ 主流程）。
// 开关 TCK_CARD 关 = 404 零读；开 = owner 会话（写端点限流）→ 应用服务 generateTodayTckCards
// （采集三源 → 分类 → AI 选题 → AI 写卡/事实核对/闸门/打包 → 存储，批次 + 每日上限 429）。
// 成功 200 {object:'tckCards', items:[{hash,cardId,title,createdAt,meta}], topicBasis, quota}；同时生成中 409。
import { NextResponse } from 'next/server';
import { tckEnabled, defaultTckBundleStore } from '@/server/tck/feature.mjs';
import { collectFacts } from '@/server/tck/sources/index.mjs';
import { createLabelFacts } from '@/server/tck/labelFacts.mjs';
import { generateTodayTckCards } from '@/server/tomorrow/application/tckCards';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
// 调度内核（AGENT-ROLES §6.3）：打开今天页现生成是 content.tck 作业（即时车道：只管预算闸/审计/超时；同人互斥仍由生成侧 409 管）
import { runJob } from '@/server/tomorrow/kernel/scheduler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export function POST(request) {
  return tckGenerate(request);
}

export async function tckGenerate(request, deps = {}) {
  const enabled = deps.tckEnabled ?? tckEnabled;
  if (!enabled()) {
    return NextResponse.json({ object: 'error', code: 'tck.disabled' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  // 体可选：{ auto:true } = 页面自动触发（尊重简报暂停，423 tck.paused）；缺省/手动 = 用户主动生成（同时恢复暂停）。
  let auto = false;
  try { const parsed = await (deps.parseJsonObject ?? parseJsonObject)(request, { optional: true }); auto = !!(parsed.ok && parsed.body.auto === true); } catch {}
  let result;
  try {
    result = await runJob('content.tck', { actor: session.actor, trigger: auto ? 'page.auto' : 'page', timeoutMs: 5 * 60e3 }, () => (deps.generate ?? generateTodayTckCards)(session.actor, {
      auto,
      store: (deps.store ?? defaultTckBundleStore)(),
      collectFacts: deps.collectFacts ?? collectFacts,
      // 模型标签口（任务卡十四）：默认注入 labelProducer 胶水；LABEL_PRODUCER_ENABLED 默认关 → 零模型调用、
      // 规则标签路径不变；开且只补 unknown 轴（规则轴不覆盖），失败不影响生成。
      labelFacts: deps.labelFacts ?? createLabelFacts({ env: process.env }),
      ...(deps.generateCards ? { generateCards: deps.generateCards } : {}),
      ...(deps.ports ? { ports: deps.ports } : {}),
      ...(deps.buildStarter ? { buildStarter: deps.buildStarter } : {}),
    }));
    if (!result || typeof result.status !== 'number') {
      const budget = result?.code === 'budget_exhausted';
      result = { status: budget ? 429 : 502, body: { object: 'error', code: budget ? 'tck.budget_exhausted' : 'tck.generate_failed', message: String(result?.message || result?.code || '').slice(0, 200) } };
    }
  } catch (error) {
    result = { status: 502, body: { object: 'error', code: 'tck.generate_failed', message: String((error && error.message) || error).slice(0, 200) } };
  }
  return NextResponse.json(result.body, { status: result.status, headers: session.headers });
}
