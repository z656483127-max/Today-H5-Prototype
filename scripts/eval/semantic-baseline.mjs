// Before 基线：用当前规则链（routeIntent → responsePlanFor → planResponse / memoryActionOf / materialAnalysisGuide）
// 跑类别级评测集，输出各类准确率与体验指标。纯离线、零模型调用、不改任何运行时行为。
// 用法：node scripts/eval/semantic-baseline.mjs [--json out.json] [--md out.md]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeIntent } from '../../server/tomorrow/intentRouter.js';
import { responsePlanFor } from '../../server/tomorrow/chat/reply.js';
import { materialAnalysisGuide } from '../../server/tomorrow/chat/materialAnalysis.js';
import { scoreCases, markdownReport } from './semantic-score.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'docs/plan/semantic-eval/cases.json'), 'utf8'));

export function attachmentContextOf(c) {
  if (!c.attachment) return null;
  const a = c.attachment;
  return { currentCount: a.current, earlierDocsCount: a.earlier, repeated: a.repeated === true,
    currentText: a.current ? 'IMG_7.jpg：米黄色墙面、空调、器械架' : '', earlierText: a.earlier ? '之前的附件：IMG_7.jpg' : '' };
}

export function rulePrediction(c) {
  const history = [...(c.history || []), { role: 'user', content: c.text }];
  const intent = routeIntent(c.text.replace(/〔附件：[^〔〕\n]{1,160}〕/g, ' ').trim());
  const att = attachmentContextOf(c);
  const plan = responsePlanFor({ history, intent, lastUser: history[history.length - 1], lastUserText: c.text, attachmentContext: att });
  if (!plan) return { error: 'plan_null' };
  return {
    action: (plan.mode === 'action' || plan.mode === 'deliver') && !!plan.needs_action,
    artifact: !!plan.artifact_allowed,
    ask: !!plan.needs_clarification,
    unknown: !!(plan.flags && plan.flags.unknownTerm),
    memory: plan.memory_action,
    repeat: !!(plan.flags && plan.flags.repeatAttachment),
    material_guide: !!materialAnalysisGuide(att),
    det_intent: intent.intent,
    reason: plan.reason,
  };
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const preds = Object.fromEntries(cases.map((c) => [c.id, rulePrediction(c)]));
  const scored = scoreCases(cases, preds);
  const args = process.argv.slice(2);
  const jsonAt = args.indexOf('--json'); const mdAt = args.indexOf('--md');
  if (jsonAt >= 0) fs.writeFileSync(args[jsonAt + 1], JSON.stringify(scored, null, 1));
  const md = markdownReport('Before（当前规则）', scored);
  if (mdAt >= 0) fs.writeFileSync(args[mdAt + 1], md + '\n');
  console.log(md);
}
