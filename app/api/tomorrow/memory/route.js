import { NextResponse } from 'next/server';
import { memoryRequest } from '@/server/tomorrow/memoryHttp';
import { normalizeMemoryError } from '@/server/tomorrow/errorEnvelope';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { recordCommandTurn } from '@/server/tomorrow/application/messages';
export const runtime='nodejs';
export const dynamic='force-dynamic';
// W2-B：错误信封统一。memoryHttp 旧形状（401/403 缺 code、裸码 not_found/conflict、无效 JSON 缺 message）
// 在此归一为 {object:'error', code:demo.*, message}；状态码不变。
// W3-A：POST 写端点接每 actor 每端点限流（GET 读不限）；429 由 ownerWriteSession 直接返回。
async function normalize(res) {
  if (res.ok) return res;
  const json = await res.clone().json().catch(() => null);
  const e = normalizeMemoryError({ status: res.status, json });
  return NextResponse.json(e.body, { status: e.status });
}
export async function GET(r){
  const q=new URL(r.url).searchParams;
  const res=await normalize(await memoryRequest(r,'GET'));
  // B1a #47：禁忌区读口——?type=taboo 过滤（默认仍返回全部，含 taboo，不破坏既有语义）。
  const type=q.get('type');
  if(res.ok && (type==='fact'||type==='taboo')){
    const json=await res.json();
    const items=(json.items||[]).filter(f=>(f.type||'fact')===type);
    return NextResponse.json({ok:true,items,counts:{total:items.length},type},{status:200});
  }
  return res;
}
export async function POST(r){
  // 动力学事件：记忆确认 = 用户把事交给我们（R1 信任复利流入）
  // 用 clone().text() 同步读 body（request 的 body 只能消费一次，clone 保原请求可用）
  try {
    const text = await r.clone().text().catch(() => '');
    let body = {};
    try { body = JSON.parse(text || '{}'); } catch (_) { body = {}; }
    const { emit, EVENTS } = await import('@/server/tomorrow/dynamics/publish');
    const sess = ownerWriteSession(r);
    await emit(EVENTS.MEMORY_CONFIRMED, { actor: (sess && sess.ok && sess.actor) || null, text: String((body && body.text) || '').slice(0, 120), at: Date.now() });
  } catch (_) { /* 动力学失败不影响记忆写入 */ }
  const session=ownerWriteSession(r);if(!session.ok)return session.response;
  const turnBody = await r.clone().json().catch(() => null);
  const res = await normalize(await memoryRequest(r,'POST'));
  if (!res.ok || !turnBody || !turnBody.turn) return res;
  // 「记住：X」指令轮落进会话账本（DSH 审计 ⑥）：回执由服务端拼，不收客户端文案
  const json = await res.clone().json().catch(() => null);
  const fact = json && (json.fact || json.item);
  const dup = !!(json && json.duplicate);
  const receipt = dup ? '这条已经记过了：「' + String(turnBody.text || '').slice(0, 200) + '」，没有重复添加。'
    : '记下了：「' + String(turnBody.text || '').slice(0, 200) + '」。已进记忆页，标了来源（你说的）' + (fact && fact.version ? '，版本 v' + fact.version : '') + '。';
  const recorded = recordCommandTurn(session.actor, turnBody.turn, receipt);
  return NextResponse.json({ ...json, turnRecorded: !!(recorded && recorded.ok) }, { status: res.status });
}
