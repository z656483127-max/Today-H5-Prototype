// A2 每轮记忆维护合并调用（cc 2026-12-08，v3 方案「后台调用合并」）：M1 作废判断 + M2 检索注 一次模型调用完成。
// 原来每轮各调一次（再加补注最多 3 次）；合并后：两件都不需要时 0 次，需要时 1 次。
// 规则沿用 outdated.js / gloss.js 原文（同一套判断标准），只是拼在一个提示词里、输出一个 JSON。
// 候选抽取（memoryExtract）走结构化输出 + 冻结准入契约，本轮不合并（风险说明见 MEMORY-PLAN-V3 §A2）。
import { parseOutdated } from './outdated.js';
import { parseGloss } from './gloss.js';
import { parseRelations } from './relationExtract.js';
import { parseLabels, parseReviews } from './steward.js';
import { parseMerge } from './mergeCandidates.js';
import { TOPIC_TASK, parseTopics } from './topics.js';
// 提示词文案已集中到 prompts/maintenance.js（文本逐字未改）；本文件只做任务清单/数据段拼装。
import { RELATION_TASK, LABEL_TASK, REVIEW_TASK, MERGE_TASK, labelSection, reviewSection, mergeSection, topicSection, maintenanceSystem } from '../prompts/maintenance.js';

const MAX_RECENT = 8;

// P1 记忆管家：同一次调用里可再带「敏感度」「规则复核」两件（labelFacts / reviews 非空才出现），输出同一个 JSON。
export function maintenancePrompt({ facts = [], recent = [], text = '', wantOutdated = false, wantGloss = false, wantRelations = false, labelFacts = [], reviews = [], mergePairs = [], topicFacts = [] } = {}) {
  const tasks = [];
  const shape = [];
  const n = () => '任务' + '一二三四五六七'[tasks.length];
  if (wantOutdated) {
    tasks.push(n() + '「过时」：判断他刚说的话是否明确说明某些记忆条目描述的情况【已经不再是现在的情况】（换了、改了、取消了、不再、搬了、停了、换成别的）。' +
      '只算明确的改变。以下都不算：补充细节、复述、相关但没说变、一次性的例外（"这次没坐国航"）、说别人的事、假设和计划中尚未发生的事。拿不准就不算。');
    shape.push('"outdated":[{"id":"m编号","reason":"一句话依据，引用他的原话"}]');
  }
  if (wantGloss) {
    tasks.push(n() + '「检索注」：给他刚说的话写一行检索索引。把这句话里省略的事情补全（"17号回来"如果接着"去成都出差"，就写"成都出差 12月17号回来 返程"），' +
      '把人名、地点、公司、物品写成常用叫法，并补上别人问起这件事时可能用的词（工作城市、行程、礼物、考试结果…）。' +
      '只依据给出的话，不推测没说的事；和之前几句无关就只写这句本身的要点。不超过 60 个字，空格分隔关键词或短语。');
    shape.push('"gloss":"…"');
  }
  if (wantRelations) { tasks.push(n() + RELATION_TASK); shape.push('"relations":[{"name":"名字或称呼","relation":"他对这个人的叫法/关系"}]'); }
  if (labelFacts.length) { tasks.push(n() + LABEL_TASK); shape.push('"labels":[{"id":"s编号","level":"normal|health|finance|identity|others|intimate"}]'); }
  if (reviews.length) { tasks.push(n() + REVIEW_TASK); shape.push('"review":[{"id":"r编号","valid":true,"reason":"一句话"}]'); }
  if (mergePairs.length) { tasks.push(n() + MERGE_TASK); shape.push('"merge":[{"id":"p编号","same":true,"keep":"a|b"}]'); }
  if (topicFacts.length) { tasks.push(n() + TOPIC_TASK); shape.push('"topics":[{"id":"t编号","topic":"主题","goal":false}]'); }
  const parts = [];
  if (wantOutdated) parts.push('记忆条目（关于他自己）：\n' + facts.map((f, i) => 'm' + (i + 1) + '：' + String(f.text).replace(/\s+/g, ' ').slice(0, 200)).join('\n'));
  if (wantGloss && recent.length) parts.push('他之前不久说过：\n' + recent.slice(-MAX_RECENT).map((r) => '- ' + String(r.text || '').replace(/\s+/g, ' ').slice(0, 160)).join('\n'));
  if (labelFacts.length) parts.push(labelSection(labelFacts));
  if (reviews.length) parts.push(reviewSection(reviews));
  if (mergePairs.length) parts.push(mergeSection(mergePairs));
  if (topicFacts.length) parts.push(topicSection(topicFacts));
  if (wantOutdated || wantGloss || wantRelations) parts.push('他刚说：' + String(text).slice(0, 500));
  return [
    { role: 'system', content: maintenanceSystem({ tasks, shape, wantOutdated, wantRelations }) },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

export function parseMaintenance(value, facts = [], { labelFacts = [], reviews = [], maxOutdated = 0, mergePairs = [], topicFacts = [] } = {}) {
  return { topics: parseTopics(value, topicFacts), outdated: parseOutdated(value, facts, { max: maxOutdated }), gloss: parseGloss(value), labels: parseLabels(value, labelFacts), review: parseReviews(value, reviews), relations: parseRelations(value), merge: parseMerge(value, mergePairs) };
}
