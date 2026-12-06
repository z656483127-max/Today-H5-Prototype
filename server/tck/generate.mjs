// TCK 生成缝（任务卡⑨，本轮 DSH 侧先接闸门+打包；任务 10 的主流程 cc 做）。
// 流程：facts 非空 → 选题（占位：最新 qa 事实为锚，可返回 null 表示本轮无卡）→ 写卡
//   （占位：最小合法 TSX，只引用事实原文）→ 闸门+打包 buildTckb → {hash, manifest, zip}。
// cc 接主流程（选题 prompt / 写卡 prompt 规范+正反例 / 事实核对 / 失败重试 1 次再退旧卡）时，
// 替换 pickTopic / writeCardSource 两处即可，generateCard 的接口形状不变。
import { createHash } from 'node:crypto';
import { buildTckb, defaultNodePaths } from './bundler.mjs';
import { ROOT_CLASS } from './gate.mjs';

export const GENERATE_ID_PREFIX = 'card.tck.';
export const FACT_ROWS_MAX = 6;
export const FACT_ROW_TEXT_MAX = 200;

export function dayStamp(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

// 同 actor 同本地日生成的卡片共享同一 id：同内容同 hash，重复生成命中存储去重。
export function cardIdOf(actor, now = new Date()) {
  return GENERATE_ID_PREFIX + createHash('sha256').update(JSON.stringify([actor, dayStamp(now)])).digest('hex').slice(0, 16);
}

// 选题（占位）：最近一条 qa 事实作主题锚；没有可用素材 → null（接口允许返回空）。
export function pickTopic(facts, { now } = {}) {
  const qa = facts.filter((fact) => fact && fact.kind === 'qa');
  const anchor = qa[0] ?? facts[0] ?? null;
  if (!anchor || !String(anchor.text ?? '').trim()) return null;
  return { anchor, title: String(anchor.text).replace(/\s+/g, ' ').trim().slice(0, 24) };
}

// 写卡（占位）：只引用事实原文的最小合法卡片；cc 换成 prompt 驱动的正式实现（同接口）。
export function writeCardSource(topic, facts, { cardId, now } = {}) {
  const items = facts.slice(0, FACT_ROWS_MAX).map((fact) =>
    '      <li key=' + JSON.stringify(fact.id) + ' className="leading-relaxed">{'
    + JSON.stringify(String(fact.text ?? '').slice(0, FACT_ROW_TEXT_MAX)) + '}</li>');
  const summary = String(topic.anchor.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return `import { Action, defineManifest } from '@tomorrow/tck';
export const manifest = defineManifest({ type: 'feed', layout: 'auto-height', id: ${JSON.stringify(cardId)}, name: ${JSON.stringify(topic.title)}, summary: ${JSON.stringify(summary)} });
export default function Card() {
  return (
    <div className=${JSON.stringify(ROOT_CLASS)}>
      <ul className="flex flex-col gap-2">
${items.join('\n')}
      </ul>
      <Action action="chat.composer.fill" payload={{ text: ${JSON.stringify(topic.title)} }}>接着聊</Action>
    </div>
  );
}`;
}

/**
 * 生成一张卡片包（占位主流程，cc 扩充）。
 * @returns {Promise<{ok:true, hash, manifest, zip:Buffer, source, cardId, build}
 *          | {ok:false, code, status, message, stage?, errors?}>}
 */
export async function generateCard({
  actor,
  now = new Date(),
  env = process.env,
  facts = [],
  nodePaths = defaultNodePaths(env),
  cardId,
  pick = pickTopic,
  write = writeCardSource,
} = {}) {
  if (!Array.isArray(facts) || facts.length === 0) {
    return { ok: false, code: 'tck.no_facts', status: 422, message: '没有可用于生成卡片的素材（先聊两句再生成）' };
  }
  const id = cardId || cardIdOf(actor, now);
  const topic = pick(facts, { now, env, actor });
  if (!topic) return { ok: false, code: 'tck.no_topic', status: 422, message: '本轮没有适合做卡片的素材（选题为空）' };
  const source = write(topic, facts, { cardId: id, now, env, actor });
  if (typeof source !== 'string' || !source.trim()) {
    return { ok: false, code: 'tck.empty_source', status: 502, message: '写卡结果为空' };
  }
  const built = await buildTckb(source, { id, nodePaths });
  if (!built.ok) {
    return { ok: false, code: 'tck.bundle_failed', status: 502, message: '卡片未通过闸门或打包失败', stage: built.stage, errors: built.errors };
  }
  return { ok: true, hash: built.hash, manifest: built.manifest, zip: built.zip, source, cardId: id, build: built.build };
}
