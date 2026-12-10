// 记忆架构补强 #1/#2 真模型抽取验收（2026-12-11）：
// 用线上同款 memoryExtractionPrompt 抽 10 句真实说法，逐条核对 theme（主题）与 goal（目标类）是否正确。
// 用法（key 只从环境变量读，不落盘、不进仓库）：
//   DEEPSEEK_API_KEY=... node scripts/eval/memory-theme-goal.mjs
// 可选：DEEPSEEK_BASE_URL（默认 https://api.deepseek.com）、DEEPSEEK_MODEL（默认 deepseek-chat）、
//       REPLAY_OUT（默认当前目录）、ONLY（逗号分隔的用例 id）。
import fs from 'node:fs';
import { memoryExtractionPrompt } from '../../lib/prompts.js';
import { normalizeMemoryTheme } from '../../lib/memory-themes.js';
import { refineGoal } from '../../server/tomorrow/memory/goal.js';

const CASES = [
  { id: 'family', text: '我女儿小满今年5岁，最近迷上恐龙', themes: ['家人朋友'], goal: false },
  { id: 'allergy', text: '我对花生过敏，吃东西要避开', themes: ['饮食', '健康运动'], goal: false },
  { id: 'health', text: '我今年要减到60公斤，现在68，已经坚持跑步两周', themes: ['健康运动'], goal: true },
  { id: 'travel', text: '下周五去杭州出差，要待三天', themes: ['出行旅行', '工作'], goal: false },
  { id: 'study', text: '我在准备考研，每天晚上看书', themes: ['学习成长'], goal: true },
  { id: 'work', text: '我在上海做产品经理，住在徐汇', themes: ['工作', '居住生活'], goal: false },
  { id: 'money', text: '我最近在攒钱买房，目标明年年底前凑够首付', themes: ['钱和消费'], goal: true },
  { id: 'hobby', text: '周末喜欢爬山，最近在学吉他', themes: ['兴趣爱好'], goal: false },
  { id: 'license', text: '我打算今年把驾照考下来，已经报名了', themes: ['学习成长'], goal: true },
  { id: 'parents', text: '我一直想带爸妈去杭州玩，说了三年了还没成行', themes: ['出行旅行', '家人朋友'], goal: true },
];

const BASE = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
const MODEL = process.env.DEEPSEEK_MODEL || process.env.DEEPSEEK_CHAT_MODEL || 'deepseek-chat';
const KEY = process.env.DEEPSEEK_API_KEY;
const today = new Date().toISOString().slice(0, 10);
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;

async function callModel(text) {
  const res = await fetch(BASE.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + KEY },
    signal: AbortSignal.timeout(60000),
    body: JSON.stringify({
      model: MODEL,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      max_tokens: 900,
      messages: [
        { role: 'system', content: memoryExtractionPrompt({ requireEvidence: true }) + '\n今天是 ' + today + '。' },
        { role: 'user', content: text },
      ],
    }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error('API ' + res.status + '：' + body.slice(0, 160));
  const json = JSON.parse(body);
  const content = json.choices?.[0]?.message?.content || '';
  try { return { raw: content, parsed: JSON.parse(content) }; }
  catch { throw new Error('模型输出不是 JSON：' + content.slice(0, 160)); }
}

function normalize(memories, priorTexts) {
  return (Array.isArray(memories) ? memories : []).map((m) => {
    const text = typeof m?.content === 'string' ? m.content.trim() : '';
    const theme = normalizeMemoryTheme(m?.theme);
    const judged = refineGoal(m?.goal === true, text, { priorTexts });
    return { text, theme, goal: judged.goal, reasons: judged.reasons, modelTheme: m?.theme ?? null, modelGoal: m?.goal === true };
  });
}

async function main() {
  if (!KEY) { console.error('缺少 DEEPSEEK_API_KEY（只从环境变量读）'); process.exit(2); }
  const out = [];
  let anyFail = false;
  for (const c of CASES.filter((x) => !only || only.has(x.id))) {
    try {
      const { parsed } = await callModel(c.text);
      const facts = normalize(parsed?.memories, []);
      const themeOk = facts.some((f) => c.themes.includes(f.theme));
      const goalOk = c.goal === null || facts.some((f) => f.goal === c.goal);
      const pass = facts.length > 0 && themeOk && goalOk;
      if (!pass) anyFail = true;
      out.push({ id: c.id, text: c.text, expect: { themes: c.themes, goal: c.goal }, facts, themeOk, goalOk, pass });
      console.log((pass ? 'PASS' : 'FAIL'), c.id,
        'theme=', facts.map((f) => f.theme || '(空)').join('/') || '(无)',
        'goal=', facts.map((f) => f.goal ? 'true' : 'false').join('/') || '(无)',
        '|', String(facts[0]?.text || '').slice(0, 50));
    } catch (error) {
      anyFail = true;
      out.push({ id: c.id, text: c.text, error: String(error.message || error), pass: false });
      console.log('FAIL', c.id, String(error.message || error).slice(0, 160));
    }
  }
  const pass = out.filter((x) => x.pass).length;
  console.log('score', pass + '/' + out.length);
  const file = (process.env.REPLAY_OUT || '.') + '/memory-theme-goal-' + Date.now().toString(36) + '.json';
  fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), model: MODEL, pass, total: out.length, out }, null, 2));
  console.log('wrote', file);
  process.exit(anyFail ? 1 : 0);
}

main();
