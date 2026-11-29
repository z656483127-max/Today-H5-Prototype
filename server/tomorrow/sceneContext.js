// B1a #38 场景判定（规则版，OWN）——四值场景枚举 + 呈现变换纯函数 + 场景状态 JSON 域落库。
// 诚实口径：本模块的 scene 是演示面板/显式通道传入的"场景参数"，不是真实环境感知
// （无传感器/定位/系统日历推断）；rule 一律标注「演示场景（规则版）· 非真实环境感知」。
// 与 contextDecision.js（x-tomorrow-context 头通道，三值 work/commute/rest）不冲突：本模块提供完整
// B2 四值枚举（工作/通勤/居家/休息）+ 场景状态落库，供 UI 面板与后续真实场景通道使用；
// feed 决策链本批不挂接（由整合批统一），两通道并存。
import fs from 'node:fs';
import path from 'node:path';

export const SCENES = ['work', 'commute', 'home', 'rest'];
export const SCENE_LABEL = { work: '工作', commute: '通勤', home: '居家', rest: '休息' };

// 纯函数：{scene, decision, reason} → 新的 {decision, reason}（不改输入对象，无副作用，不读写状态）。
// 规则（位于决策链最末，只作用于 give_now，与四态优先级口径一致）：
//   work/home → 保持（give_now 或 give_brief 按原决策，不作变换）
//   commute + give_now → give_brief，reason 追加「情境=通勤，只能读短」
//   rest + give_now → later，reason 追加「情境=休息，稍后再给」
//   非法/缺省 scene → 不改变；give_brief/later/skip 不被任何场景覆盖
export function applyScene({ scene, decision, reason } = {}) {
  const base = typeof reason === 'string' ? reason : '';
  if (!SCENES.includes(scene)) return { decision, reason: base };
  if (scene === 'work' || scene === 'home') return { decision, reason: base };
  if (decision !== 'give_now') return { decision, reason: base };
  if (scene === 'commute') return { decision: 'give_brief', reason: base + '；情境=通勤，只能读短' };
  return { decision: 'later', reason: base + '；情境=休息，稍后再给' }; // rest
}

// ---------- 场景状态 JSON 域落库（actor 级单值；与 feedback/memory 状态文件同构） ----------
// 路径：TOMORROW_SCENE_PATH || STORE_DATA_DIR/scene-state.json；写为临时文件 + rename 原子替换；
// 读损坏 fail-closed（抛错，路由层 503）。
const STATE_VERSION = 1;

export function sceneStatePath(env = process.env) {
  return env.TOMORROW_SCENE_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'scene-state.json');
}

export function createSceneStore({ filePath = sceneStatePath(), now = Date.now } = {}) {
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    if (!fs.existsSync(filePath)) return { version: STATE_VERSION, actor: null, scene: null, updatedAt: null };
    const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!s || s.version !== STATE_VERSION || !(s.scene === null || SCENES.includes(s.scene))) {
      throw new Error('invalid scene state');
    }
    return s;
  };
  const get = (actor) => {
    const s = read();
    if (s.actor !== actor) return { actor, scene: null, updatedAt: null };
    return s;
  };
  const set = (actor, scene) => {
    const next = { version: STATE_VERSION, actor, scene, updatedAt: new Date(ts()).toISOString() };
    const tmp = filePath + '.tmp-' + Math.random().toString(36).slice(2);
    fs.writeFileSync(tmp, JSON.stringify(next), 'utf8');
    fs.renameSync(tmp, filePath);
    return { ok: true, ...next };
  };
  return { get, set };
}
