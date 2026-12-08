// capabilities/embed/index.js —— embed 能力部件（语义嵌入，2026-12-01）
// 性价比方案：阿里 DashScope text-embedding-v3（已有 DASHSCOPE_API_KEY，有免费额度）。
// 无 key → enabled=false（显式未接入，不假装）。失败显式 ok:false，不返回假向量。
const DASHSCOPE_EMBED_URL = 'https://dashscope.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding';
const MODEL = 'text-embedding-v3';
const DIM = 1024;

function keyOf(env = process.env) {
  return env.DASHSCOPE_API_KEY || '';
}

export const embedCapability = {
  meta: {
    id: 'embed',
    kind: 'embedding',
    label: '语义嵌入（阿里 text-embedding-v3）',
    cost: 'free', // 免费额度内
    enabled: !!keyOf(),
  },

  async probe() {
    if (!keyOf()) return { ok: false, detail: '未配置 DASHSCOPE_API_KEY（未接入）' };
    return { ok: true, detail: '阿里 text-embedding-v3 已配置（' + DIM + ' 维）' };
  },

  describe() {
    return {
      kind: 'embedding',
      inputs: { texts: '字符串数组（1-25 条）' },
      outputs: { embeddings: 'number[][]（每条 ' + DIM + ' 维）' },
      note: '用于记忆语义检索（关键词→语义升级）；无 key 时部件未接入',
    };
  },

  // run({texts}) → {ok, data:{embeddings}, basis}
  async run({ texts = [] } = {}) {
    if (!Array.isArray(texts) || !texts.length || texts.length > 25 ||
        !texts.every(text => typeof text === 'string' && text.trim())) {
      return { ok: false, code: 'embed.invalid_input', message: '请提供 1 至 25 条非空文本' };
    }
    const list = texts;
    const key = keyOf();
    if (!key) return { ok: false, code: 'embed.not_configured', message: '未配置 DASHSCOPE_API_KEY（部件未接入）' };
    try {
      const r = await fetch(DASHSCOPE_EMBED_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: MODEL, input: { texts: list }, parameters: { dimension: DIM, text_type: 'document' } }),
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        return { ok: false, code: 'embed.upstream_error', message: 'embedding HTTP ' + r.status, detail: t.slice(0, 200) };
      }
      const j = await r.json();
      const rows = j?.output?.embeddings;
      const invalid = { ok: false, code: 'embed.invalid_response', message: '向量响应缺项、索引重复或维度无效' };
      if (!Array.isArray(rows) || rows.length !== list.length) return invalid;
      const embeddings = new Array(list.length);
      for (const row of rows) {
        const index = row?.text_index;
        if (!Number.isInteger(index) || index < 0 || index >= list.length || embeddings[index] ||
            !Array.isArray(row.embedding) || row.embedding.length !== DIM || !row.embedding.every(Number.isFinite)) return invalid;
        embeddings[index] = row.embedding;
      }
      return { ok: true, data: { embeddings, model: MODEL, dim: embeddings[0].length }, basis: '阿里 DashScope ' + MODEL };
    } catch (e) {
      return { ok: false, code: 'embed.upstream_error', message: 'embedding 调用失败：' + String((e && e.message) || e) };
    }
  },
};
