// POST /api/tomorrow/tck/generate —— 触发生成（任务卡⑨，本轮先接闸门+打包调用；生成主流程 cc 做）。
// 开关 TCK_CARD 关 = 404 零读；开 = owner 会话（写端点限流）→ 信息源采集 → 生成缝（选题/写卡/闸门/打包）
// → 存储（指纹去重 + 每日上限 TCK_DAILY_LIMIT，超限 429）。请求体本轮仅容错读取（cc 加选题参数时在此扩展）。
import { NextResponse } from 'next/server';
import { tckEnabled, defaultTckBundleStore } from '@/server/tck/feature.mjs';
import { collectFacts } from '@/server/tck/sources/index.mjs';
import { generateCard } from '@/server/tck/generate.mjs';
import { ownerSession } from '@/server/tomorrow/ownerRead';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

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
  // 请求体本轮不做约束（cc 接选题参数时在此解析）；解析失败按空体继续。
  try {
    await request.json();
  } catch {
    /* 空体/非 JSON 容忍 */
  }
  const collect = deps.collectFacts ?? collectFacts;
  const make = deps.generateCard ?? generateCard;
  let collected;
  try {
    collected = await collect({ actor: session.actor, now: new Date(), env: process.env });
  } catch {
    collected = { facts: [], sourceRuns: [] };
  }
  let built;
  try {
    built = await make({ actor: session.actor, now: new Date(), env: process.env, facts: collected.facts, sourceRuns: collected.sourceRuns });
  } catch (error) {
    built = { ok: false, code: 'tck.generate_failed', status: 502, message: String((error && error.message) || error).slice(0, 200) };
  }
  if (!built.ok) {
    return NextResponse.json({
      object: 'error',
      code: built.code ?? 'tck.generate_failed',
      message: built.message,
      ...(built.stage ? { stage: built.stage } : {}),
      ...(built.errors ? { errors: built.errors } : {}),
      sourceRuns: collected.sourceRuns,
    }, { status: built.status ?? 502, headers: session.headers });
  }
  const store = (deps.store ?? defaultTckBundleStore)();
  let saved;
  try {
    saved = store.save({ hash: built.hash, zip: built.zip, ownerId: session.actor, cardId: built.cardId, title: built.manifest?.name ?? null });
  } catch {
    saved = { ok: false, status: 503, code: 'tck.store_error', message: '卡片包存储暂不可用' };
  }
  if (!saved.ok) {
    return NextResponse.json({
      object: 'error',
      code: saved.code ?? 'tck.store_error',
      message: saved.message,
      ...(saved.quota ? { quota: saved.quota } : {}),
    }, { status: saved.status ?? 503, headers: session.headers });
  }
  return NextResponse.json({
    object: 'tckCard',
    hash: built.hash,
    cardId: built.cardId,
    manifest: built.manifest,
    created: saved.created,
    quota: saved.quota,
    sourceRuns: collected.sourceRuns,
  }, { status: 200, headers: session.headers });
}
