// S0 上下文容量探针（cc 2026-12-07）：DeepSeek 实际能收多少、首字延迟多少、中文 token 换算多少——按实测定窗口，不按口径。
// 用法：DEEPSEEK_API_KEY=… node scripts/ctx-probe.mjs [model] [档位k,逗号分隔]
// 每档：塞一段中文填充（中间埋一个暗号），问暗号——同时测 ① 收不收得下 ② 首字延迟 ③ 长上下文里还找不找得到（大海捞针）。
// 输出一行一档 JSON；最后一行给建议窗口 = 能收下且找得到的最大档 × 0.9。
const BASE = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
const KEY = process.env.DEEPSEEK_API_KEY;
const model = process.argv[2] || process.env.DEEPSEEK_MODEL || 'deepseek-chat';
const tiers = (process.argv[3] || '8,32,64,128,200,256,512,1000').split(',').map(Number);
const UNIT = '今天天气不错，我们去公园散步，路上看到很多人在锻炼身体。'; // 26 字

async function probe(k) {
  const secret = '暗号' + Math.random().toString(36).slice(2, 8).toUpperCase();
  // 先按 1 字≈0.6 token 粗估填充量，实际以 usage.prompt_tokens 为准
  const reps = Math.max(1, Math.round((k * 1000) / 0.6 / UNIT.length));
  const half = Math.floor(reps / 2);
  const filler = UNIT.repeat(half) + '\n【重要：' + secret + '】\n' + UNIT.repeat(reps - half);
  const body = { model, stream: true, stream_options: { include_usage: true }, max_tokens: 30,
    messages: [{ role: 'system', content: '只回答问题，不要多说。' }, { role: 'user', content: filler + '\n\n上文里【重要：…】括号中的暗号是什么？只回暗号。' }] };
  const t0 = Date.now();
  let first = null, text = '', usage = null, status = 0, err = null;
  try {
    const res = await fetch(BASE + '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + KEY }, body: JSON.stringify(body) });
    status = res.status;
    if (!res.ok) { err = (await res.text()).slice(0, 200); }
    else {
      const dec = new TextDecoder(); let buf = '';
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i; while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:') || line === 'data: [DONE]') continue;
          try { const j = JSON.parse(line.slice(5)); const d = j.choices?.[0]?.delta?.content; if (d) { if (first === null) first = Date.now() - t0; text += d; } if (j.usage) usage = j.usage; } catch {}
        }
      }
    }
  } catch (e) { err = String(e.message || e).slice(0, 200); }
  const chars = filler.length;
  return { tierK: k, status, ok: status === 200 && !err, found: text.includes(secret.slice(2)), firstTokenMs: first, totalMs: Date.now() - t0,
    promptTokens: usage?.prompt_tokens ?? null, cacheHit: usage?.prompt_cache_hit_tokens ?? null, chars, tokPerChar: usage?.prompt_tokens ? +(usage.prompt_tokens / chars).toFixed(3) : null, reply: text.slice(0, 40), err };
}

const rows = [];
for (const k of tiers) { const r = await probe(k); rows.push(r); console.log(JSON.stringify(r)); if (!r.ok && r.status >= 400 && r.status < 500) break; }
const good = rows.filter((r) => r.ok && r.found && r.promptTokens);
const max = good.length ? Math.max(...good.map((r) => r.promptTokens)) : null;
console.log(JSON.stringify({ model, maxAcceptedTokens: max, suggestedWindow: max ? Math.floor(max * 0.9) : null }));
