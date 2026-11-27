// Tomorrow DEMO 规则端口（rule/mock）：把用户输入的明日事项整理成结构化行动清单。
// 诚实约束：不编造精确时间、联系人与事实；缺失标待确认；不输出未校准的自信分数。
const DAY = ['明天', '后天', '今天', '本周', '下周', '月底'];
const SLOT = ['凌晨', '早上', '上午', '中午', '下午', '傍晚', '晚上', '夜里'];
const MAX_LEN = 2000;

const LEAD = new RegExp('^(' + DAY.join('|') + ')?(' + SLOT.join('|') + ')?');

// 只在「开头」识别时间标记：避免把「本周进度」这类名词里的词剥掉
function leadingWhen(part) {
  const m = LEAD.exec(part);
  const day = (m && m[1]) || '';
  const slot = (m && m[2]) || '';
  return { day, slot, rest: part.slice((m && m[0]) ? m[0].length : 0) };
}

function dayOf(text) {
  const m = new RegExp('(' + DAY.join('|') + ')').exec(text);
  return (m && m[1]) || '';
}

export function generateChecklist(text) {
  const source = String(text == null ? '' : text).trim();
  if (!source) return { ok: false, error: '请输入明日事项（text 必填）' };
  if (source.length > MAX_LEN) return { ok: false, error: '输入过长（最多 ' + MAX_LEN + ' 字）' };

  const segments = source.split(/[。；;\n]/).map((s) => s.trim()).filter(Boolean);
  const items = [];
  for (const seg of segments) {
    if (/^(帮我)?(整理|归纳|列出)/.test(seg) || /行动清单$/.test(seg)) continue; // 指令句，不是事项
    const segDay = dayOf(seg);
    for (const part of seg.split(/[，,]/).map((x) => x.trim()).filter(Boolean)) {
      const { day, slot, rest } = leadingWhen(part);
      const when = (day || segDay) + slot || day || slot || null;
      const what = rest.replace(/^[，,、\s]+|[，,、\s]+$/g, '').trim();
      if (!what) continue;
      const needsContact = /联系|供应商|客户|王总|张总|李总|对方|报价/.test(what);
      items.push({
        what,
        when: when || null,
        sourceQuote: seg,
        confirmNeeded: needsContact || !when,
        note: needsContact ? '对象/联系方式未提供，未编造' : (!when ? '时间未提供，未编造' : null),
      });
    }
  }
  if (!items.length) return { ok: false, error: '未识别到事项，请补充具体内容（例如：明天上午整理方案）' };

  const hasPreciseTime = /\d{1,2}\s*[:：]\s*\d{2}/.test(source);
  const hasContact = items.some((i) => /联系|供应商|客户|报价/.test(i.what));
  const uncertainties = [];
  if (!hasPreciseTime) uncertainties.push('未提供具体时间点（仅到时段），未自动补出精确时间');
  if (hasContact) uncertainties.push('涉及联系人/对象信息缺失，未编造，请自行补充');
  if (items.some((i) => !i.when)) uncertainties.push('部分事项未给出时间，已标为待确认');

  const day = DAY.find((d) => source.includes(d)) || '';
  const title = (day ? day + '行动清单' : '行动清单') + '（' + items.length + ' 项）';

  return {
    ok: true,
    draft: {
      title,
      items,
      evidence: { sourceText: source, quotes: [...new Set(items.map((i) => i.sourceQuote))] },
      uncertainties,
      mode: 'rule',
      modeLabel: '规则演示（模拟生成）',
      confidence: null,
      generatedAt: new Date().toISOString(),
    },
  };
}
