import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { extractSignals } from '@/server/tomorrow/signalExtract';
import { createProfileStore } from '@/server/tomorrow/personProfile';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// B2 #37 信号提取端点：POST 文本 → 四类可观测信号（ownerWriteSession：401/403/429 统一信封+写限流）。
// 信号同时追加进画像观察序列（personProfile 表现层弱先验来源，上限 50 条）。
// 诚实口径：rule 声明「可观测信号（规则版）· 无证据字段为 null 不猜测」。
const RULE = '可观测信号（规则版）· 无证据字段为 null 不猜测';
// B3 批3 契约映射：Muse 模块 1 信号读口 GET → {items:[{id,name,source,at,fresh,last}]}。
// 规则版无外接数据源（日历/天气/消息均未接）→ 空列表是合法状态，绝不编信号名。
export async function GET(request) {
  return readForOwner(request, () => ({
    object: 'signals',
    mode: 'rule',
    items: [],
    note: '未接信号源：信号列表为空是合法状态（规则版无外接数据源，不编造信号名）',
    rule: RULE,
  }));
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  const text = typeof body.text === 'string' ? body.text : '';
  if (!text.trim()) return NextResponse.json(errorBody('demo.invalid_input', 'text 必填'), { status: 400 });
  const r = extractSignals({ text });
  const obs = createProfileStore().appendObservation(session.actor, { signals: r.signals });
  if (!obs || obs.ok === false) {
    return NextResponse.json(errorBody('demo.storage_error', '观察写入失败，请稍后再试'), { status: 503, headers: session.headers });
  }
  return NextResponse.json({ object: 'signals', signals: r.signals, confidence: r.confidence, rule: RULE }, { headers: session.headers });
}
