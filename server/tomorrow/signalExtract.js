// B2 #37 可观测信号提取（规则版，OWN）——从对话文本提取四类可观测信号。
// 诚实口径：只做可观测的文本特征计数（情绪标记/句长/抽象-具体词/节奏提示），
// 无证据字段一律 null、绝不猜测；confidence 只反映"证据量"，不是推断置信度。
// 节奏（停顿/连续作答）文本本身给不出——除非调用方传入节奏提示（如 VAD/时间戳），否则 rhythm=null。

const EMOTION_MARKERS = ['！', '!', '太', '非常', '好烦', '讨厌', '喜欢', '开心', '焦虑', '累死', '气死', '烦死', '崩溃', '兴奋', '难过', '担心', '着急', '生气', '感动', '惊喜'];
const ABSTRACT_WORDS = ['概念', '价值', '意义', '系统', '趋势', '可能', '大概', '感觉', '重要', '整体', '战略', '逻辑', '原则', '本质', '方向', '层面', '认知', '长期', '抽象', '体验', '判断', '边界', '共识'];
const CONCRETE_CUES = /(\d{1,2}[:：]\d{2}|[0-9]+(点|时|分|天|周|月|年|个|页|份|元|万|次)|客户|会议|表格|文件|邮件|发票|报表|电话|微信|打车|吃饭|睡觉|开会|整理|发送|填写|预约|买|订)/g;

function countMarkers(text, list) {
  let n = 0;
  for (const m of list) {
    let i = 0;
    while ((i = text.indexOf(m, i)) !== -1) { n++; i += m.length; }
  }
  return n;
}

function sentenceStats(text) {
  const parts = text.split(/[。！？!?\n]+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { count: 0, avgLen: 0 };
  let chars = 0;
  for (const p of parts) chars += p.replace(/\s+/g, '').length;
  return { count: parts.length, avgLen: Math.round(chars / parts.length) };
}

// 纯函数：{text, rhythmHint} → {signals:{tone,length,abstraction,rhythm}, confidence}
//   tone:        'strong'（情绪标记≥2）| 'mild'（=1）| null（0，无证据不猜）
//   length:      'short'（均句长≤12）| 'medium'（≤30）| 'long'（>30）| null（空文本）
//   abstraction: 'abstract'（抽象词>具体线索）| 'concrete'（具体线索>抽象词）| 'mixed'（相等且>0）| null（均0）
//   rhythm:      rhythmHint.pauses 存在时 'rapid'（无停顿）/ 'hesitant'（有停顿）；未提供 → null（停顿未知）
//   confidence:  'high'（文本≥80字且 tone/length/abstraction 全非 null）| 'medium'（≥20字）| 'low'
export function extractSignals({ text, rhythmHint } = {}) {
  const t = typeof text === 'string' ? text : '';
  const trimmed = t.trim();
  if (!trimmed) return { signals: { tone: null, length: null, abstraction: null, rhythm: null }, confidence: 'low' };

  const emotion = countMarkers(trimmed, EMOTION_MARKERS);
  const tone = emotion >= 2 ? 'strong' : emotion === 1 ? 'mild' : null;

  const { avgLen } = sentenceStats(trimmed);
  const length = avgLen > 30 ? 'long' : avgLen > 12 ? 'medium' : 'short';

  const abs = countMarkers(trimmed, ABSTRACT_WORDS);
  const con = (trimmed.match(CONCRETE_CUES) || []).length;
  const abstraction = abs === 0 && con === 0 ? null : abs > con ? 'abstract' : con > abs ? 'concrete' : 'mixed';

  let rhythm = null;
  if (rhythmHint && Array.isArray(rhythmHint.pauses)) rhythm = rhythmHint.pauses.length > 0 ? 'hesitant' : 'rapid';

  const evidence = [tone, length, abstraction].filter((v) => v !== null).length;
  const confidence = trimmed.replace(/\s+/g, '').length >= 80 && evidence >= 3 ? 'high'
    : trimmed.replace(/\s+/g, '').length >= 20 ? 'medium'
      : 'low';

  return { signals: { tone, length, abstraction, rhythm }, confidence };
}
