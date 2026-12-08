import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createSceneStore, SCENES, SCENE_LABEL } from '@/server/tomorrow/application/capacity';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// B1a #38 场景判定端点：POST 写当前场景（ownerWriteSession：401/403/429 统一信封 + 写方法限流），
// GET 读当前场景 + 四值枚举清单。场景状态落 JSON 域（sceneContext.createSceneStore，actor 级单值）。
// 诚实口径：rule 标注「场景（规则版）· 非真实环境感知」，不冒充环境感知。
const RULE = '场景（规则版）· 非真实环境感知';
const scenesList = () => SCENES.map((k) => ({ key: k, label: SCENE_LABEL[k] || k }));

export async function GET(request) {
  return readForOwner(request, (actor) => {
    const s = createSceneStore().get(actor);
    return {
      object: 'sceneState',
      scene: s.scene,
      label: s.scene ? (SCENE_LABEL[s.scene] || s.scene) : null,
      scenes: scenesList(),
      updatedAt: s.updatedAt || null,
      rule: RULE,
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  const scene = typeof body.scene === 'string' ? body.scene.trim() : '';
  if (!SCENES.includes(scene)) {
    return NextResponse.json(errorBody('demo.invalid_input', 'scene 仅支持 ' + SCENES.join('/')), { status: 400 });
  }
  const r = createSceneStore().set(session.actor, scene);
  return NextResponse.json(
    { object: 'sceneState', scene: r.scene, label: SCENE_LABEL[r.scene], scenes: scenesList(), updatedAt: r.updatedAt, rule: RULE },
    { headers: session.headers },
  );
}
