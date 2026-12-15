import { NextResponse } from 'next/server';
import { memoryRequest } from '@/server/tomorrow/memoryHttp';
import { normalizeMemoryError } from '@/server/tomorrow/errorEnvelope';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { recordCommandTurn } from '@/server/tomorrow/application/messages';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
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
  if(res.ok){
    const json=await res.clone().json().catch(()=>null);
    if(json && Array.isArray(json.items)){
      if(type==='fact'||type==='taboo'||type==='goal'){
        const items=json.items.filter(f=>(f.type||'fact')===type);
        return NextResponse.json({ok:true,items,counts:{total:items.length},type},{status:200});
      }
      // 第七轮 R7.1 B2/D3：记忆页「记着的事」默认隐藏 meta_test/system_outcome/成就记录。
      // 被存活 artifact 引用的 meta 来源 fact（如 fact-9046）仍保留在 raw store，anchors/trace 可解析；
      // 仅默认列表不展示（?includeHidden=1 可查，便于审计/追溯），不进画像/照见/重要发现/灵感（eligible 已过滤）。
      const includeHidden=q.get('includeHidden')==='1';
      if(!includeHidden){
        const visible=json.items.filter(f=>{
          const k=f&&f.factKind;
          if(k==='meta_test'||k==='system_outcome') return false;
          if(f&&f.provenance==='agent_accomplishment') return false;
          return true;
        });
        if(visible.length!==json.items.length){
          return NextResponse.json({...json,items:visible,counts:{...(json.counts||{}),total:visible.length}},{status:200});
        }
      }
    }
  }
  return res;
}
export async function POST(r){
  // 认证/限流先于读体；请求体只经 parseJsonObject 流式读一次（默认 1 MiB，超限 413）——
  // 不再 clone().text()/json() 全量预读（E-01，全局审查 2026-12-06：预读绕过上限，认证用户可 OOM）。
  const session=ownerWriteSession(r);if(!session.ok)return session.response;
  const parsed=await parseJsonObject(r);
  if(!parsed.ok)return NextResponse.json(parsed.error,{status:parsed.status,headers:session.headers});
  const body=parsed.body;
  // 动力学事件：记忆确认 = 用户把事交给我们（R1 信任复利流入）；正文取自同一次解析，不再预读。
  try {
    const { emit, EVENTS } = await import('@/server/tomorrow/dynamics/publish');
    await emit(EVENTS.MEMORY_CONFIRMED, { actor: session.actor || null, text: String(body.text || '').slice(0, 120), at: Date.now() });
  } catch (_) { /* 动力学失败不影响记忆写入 */ }
  // memoryRequest 复用同一份已解析 body，避免二次读请求流（二次读会丢 body）。
  const res = await normalize(await memoryRequest(r,'POST',undefined,parsed));
  if (!res.ok || !body.turn) return res;
  // 「记住：X」指令轮落进会话账本（DSH 审计 ⑥）：回执由服务端拼，不收客户端文案
  const json = await res.clone().json().catch(() => null);
  const fact = json && (json.fact || json.item);
  const dup = !!(json && json.duplicate);
  const receipt = dup ? '这条已经记过了：「' + String(body.text || '').slice(0, 200) + '」，没有重复添加。'
    : '好，记下了：「' + String(body.text || '').slice(0, 200) + '」。'; // 12-10：不对用户说版本号/来源标注这类系统话（记忆页里点开能看来源）
  const recorded = recordCommandTurn(session.actor, body.turn, receipt);
  return NextResponse.json({ ...json, turnRecorded: !!(recorded && recorded.ok) }, { status: res.status });
}
