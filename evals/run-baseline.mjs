// AI-2.5 基线运行脚本：对 20 条样本跑 rule + fake，输出逐例结果 JSON 与原始草稿/拒答。
// 纯离线，不启动服务、不读密钥、不外呼。输出写入 evals/baseline-results.json。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreAll, summarize } from './scorer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const casesPath = path.join(__dirname, 'planner-cases-v1.json');
const outPath = path.join(__dirname, 'baseline-results.json');

const doc = JSON.parse(fs.readFileSync(casesPath, 'utf8'));
const rows = await scoreAll(doc.cases);
const tally = summarize(rows);

const result = {
  generatedAt: new Date().toISOString(),
  casesFile: 'planner-cases-v1.json',
  note: '客观项=拒答符合性/条目数范围/sourceQuote来自inputText/不编造电话号码/不编造精确时间；语义项(requiredQuestions/记忆参考/forbiddenInferences自然语言)记 UNKNOWN，不字面匹配，不计入通过。无真实模型=整体质量 UNKNOWN。',
  tally,
  rows,
};

fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');
console.log('=== AI-2.5 基线汇总 ===');
console.log('total:', tally.total, 'objectivePass:', tally.objectivePass, 'objectiveFail:', tally.objectiveFail, 'subjectiveUnknown:', tally.subjectiveUnknown);
console.log('=== 逐例客观判定 ===');
for (const r of rows) {
  console.log(
    `${r.id} [${r.category}] rule=${r.rule.objective}(items=${r.rule.items}${r.rule.abstained ? ',abstain' : ''}) fake=${r.fake.objective}(items=${r.fake.items}${r.fake.abstained ? ',abstain' : ''}) subj=${r.rule.subjective}`
  );
}
console.log('=== 结果已写', outPath, '===');
