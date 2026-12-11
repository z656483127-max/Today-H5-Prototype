// 提示词资产总入口（2026-12-11「提示词集中管理」）
// 盘点口径：server/tomorrow 各业务模块里散落的模型提示词，按域搬到这里；文案逐字未改，只搬家。
// 版本口径：每个域一个 DOMAIN_VERSION，每个提示词一个语义化版本（PROMPT_VERSIONS）。
// 改文案必须同时升版本，并在交付说明里列出受影响的评测/测试（便于和评测分数对照）。
//
// 不在本目录的提示词：
//   · lib/prompts.js（主对话人设 PERSONA / 动态上下文 / 抽取 / 卡片 / 四我 / 四声 / 缺口 / 因果链）——
//     该文件属 cc 保留文件（见 COLLAB-GITHUB.md：AI 不碰），本轮不搬动、不改行为。
//   · server/tomorrow/chat/* 与 application/chat.js 里的【】指导段——同属 cc 保留文件，本轮只读不改。
import * as persona from './persona.js';
import * as portrait from './portrait.js';
import * as maintenance from './maintenance.js';
import * as cards from './cards.js';
import * as files from './files.js';
import * as guards from './guards.js';

export const PROMPT_BUNDLE_VERSION = '1.0.0';
export const PROMPT_DIRECTORY = 'server/tomorrow/prompts';

// 域清单：domain / 说明 / 域版本 / 模块 / 该域每个提示词的版本。
export const PROMPT_DOMAINS = Object.freeze([
  { domain: 'persona', label: '人设与子任务身份', version: persona.PERSONA_DOMAIN_VERSION, module: './persona.js', prompts: persona.PROMPT_VERSIONS },
  { domain: 'portrait', label: '画像与推断（行为模式/权力压力/提醒/布局/标签）', version: portrait.PORTRAIT_DOMAIN_VERSION, module: './portrait.js', prompts: portrait.PROMPT_VERSIONS },
  { domain: 'maintenance', label: '记忆维护与抽取（过时/检索注/画像/日记/维护/判定）', version: maintenance.MAINTENANCE_DOMAIN_VERSION, module: './maintenance.js', prompts: maintenance.PROMPT_VERSIONS },
  { domain: 'cards', label: '卡片（选题/写卡 v1-v3/版式/返修）', version: cards.CARDS_DOMAIN_VERSION, module: './cards.js', prompts: cards.PROMPT_VERSIONS },
  { domain: 'files', label: '文件产出（会议纪要/周报/待办/表格/草稿/复盘）', version: files.FILES_DOMAIN_VERSION, module: './files.js', prompts: files.PROMPT_VERSIONS },
  { domain: 'guards', label: '守卫（检查员/开口闸门/候选改写/质检重写）', version: guards.GUARDS_DOMAIN_VERSION, module: './guards.js', prompts: guards.PROMPT_VERSIONS },
]);

// 扁平索引：promptId -> { domain, version }（供后续评测绑定/改动影响面查询）。
export const PROMPT_REGISTRY = Object.freeze(Object.fromEntries(
  PROMPT_DOMAINS.flatMap(({ domain, prompts }) => Object.entries(prompts).map(([id, version]) => [id, Object.freeze({ domain, version })])),
));

export function promptVersion(id) {
  return PROMPT_REGISTRY[id] ? PROMPT_REGISTRY[id].version : null;
}

export function listPromptIds() {
  return Object.keys(PROMPT_REGISTRY);
}

export { persona, portrait, maintenance, cards, files, guards };
